#!/usr/bin/env bash
# Smoke test for the pipeline containers (Spark, dbt) and the Postgres catalog of Trino.
# Run from the repository root: bash infra/lakehouse/pipeline-smoke.sh
# Needs Docker and pnpm (dependencies installed). Checks, in order:
#   1. spark-submit writes and reads an Iceberg table through the REST catalog;
#   2. dbt debug --connection connects to Trino;
#   3. SELECT count(*) FROM postgres.public.metrics works through Trino, after the database
#      is migrated and seeded, and the postgres catalog is read-only.
# The services live in the `lakehouse` compose profile, enabled on every call below. Always
# drops the lake.pipeline_smoke schema on exit; never removes volumes. Any mismatch exits non-zero.
set -euo pipefail

SERVICES=(postgres seaweedfs lakehouse-init iceberg-rest trino)

compose() {
  docker compose --profile lakehouse "$@"
}

trino_sql() {
  compose exec -T trino trino --execute "$1"
}

# Prints a Trino scalar result as a bare string.
trino_scalar() {
  trino_sql "$1" | tr -d '"[:space:]'
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

cleanup() {
  local status=$?
  echo "Cleaning up lake.pipeline_smoke"
  trino_sql 'DROP TABLE IF EXISTS lake.pipeline_smoke.events' >/dev/null 2>&1 || true
  trino_sql 'DROP SCHEMA IF EXISTS lake.pipeline_smoke' >/dev/null 2>&1 || true
  if [ "${status}" -ne 0 ]; then
    echo "Pipeline smoke test FAILED (exit ${status})" >&2
  fi
  exit "${status}"
}
trap cleanup EXIT

echo "Starting ${SERVICES[*]}"
compose up -d --wait "${SERVICES[@]}"

# Trino reports healthy before the catalogs are guaranteed to answer, so retry briefly.
for catalog in lake postgres; do
  for attempt in $(seq 1 30); do
    if trino_sql "SHOW SCHEMAS FROM ${catalog}" >/dev/null 2>&1; then
      break
    fi
    [ "${attempt}" -eq 30 ] && fail "Trino catalog '${catalog}' did not answer"
    sleep 2
  done
done

# Start from a clean schema in case a previous run was interrupted hard.
trino_sql 'DROP TABLE IF EXISTS lake.pipeline_smoke.events' >/dev/null 2>&1 || true
trino_sql 'DROP SCHEMA IF EXISTS lake.pipeline_smoke' >/dev/null 2>&1 || true

echo "1/3 spark-submit: Iceberg write and read through the REST catalog"
spark_out="$(compose run --rm spark lake-submit /opt/lever/spark/smoke_iceberg.py)"
echo "${spark_out}"
echo "${spark_out}" | grep -q '^SPARK_ICEBERG_COUNT=3$' || fail 'Spark did not read back 3 rows'
trino_count="$(trino_scalar 'SELECT count(*) FROM lake.pipeline_smoke.events')"
echo "Trino sees ${trino_count} row(s) written by Spark"
[ "${trino_count}" = "3" ] || fail "Trino expected 3 rows written by Spark, got '${trino_count}'"

echo "2/3 dbt debug (connection only: the image has no git, which a full debug requires)"
compose run --rm dbt debug --connection

echo "3/3 Trino postgres catalog"
pg_env() {
  compose exec -T postgres printenv "$1"
}
pg_port="$(compose port postgres 5432 | sed 's/.*://')"
export DATABASE_URL="postgres://$(pg_env POSTGRES_USER):$(pg_env POSTGRES_PASSWORD)@127.0.0.1:${pg_port}/$(pg_env POSTGRES_DB)"
pnpm --filter '@lever/db...' run build
pnpm --filter @lever/db run db:migrate
pnpm --filter @lever/db run db:seed
metrics="$(trino_scalar 'SELECT count(*) FROM postgres.public.metrics')"
echo "postgres.public.metrics: ${metrics} row(s)"
case "${metrics}" in
  '' | *[!0-9]*) fail "count(*) on postgres.public.metrics returned '${metrics}'" ;;
esac
[ "${metrics}" -gt 0 ] || fail 'postgres.public.metrics is empty after the seed'
if denied="$(trino_sql "DELETE FROM postgres.public.metrics WHERE false" 2>&1)"; then
  fail 'the postgres catalog accepted a write, it must be read-only'
fi
# Any other failure (Trino down, a typo) must not pass as "read-only".
case "${denied}" in
  *'Access Denied'*) echo 'postgres catalog is read-only (Access Denied)' ;;
  *) fail "the write failed for another reason than Access Denied: ${denied}" ;;
esac

echo "Pipeline smoke test passed"
