#!/usr/bin/env bash
# End-to-end test of `pnpm pipeline:run` (spec 002, T7 of the pipeline plan).
# Run from the repository root: bash infra/lakehouse/pipeline-e2e.sh
# Needs Docker, pnpm (dependencies installed) and the lever-spark and lever-dbt images.
#
#   1. Starts Postgres and the lakehouse profile, migrates and seeds the database.
#   2. Writes this run's data, all tagged with a fresh run id: two collector files straight into
#      the bronze landing in SeaweedFS (one repeated event, one invalid event) and one pending
#      order with a fictitious customer name and street in store_orders.
#   3. Runs the pipeline twice. load_bronze and build_silver read the landing through S3Store.
#   4. Checks through Trino that the bronze holds this run's lines once, the silver deduplicated
#      and quarantined them, the order reached silver.orders, and the gold has the expected rows.
#   5. Checks that the second run left every silver and gold table identical (002/AC-3.5).
#   6. Checks that no lake table (read decoded through Trino, with a positive control on the
#      source table) and no raw object of the bucket (with a planted control object) holds the
#      customer's name or street (002/AC-3.4).
#
# The stack may hold other synthetic rows: assertions only look at rows carrying the run id, and
# the script deletes nothing. It never removes volumes.
set -euo pipefail

SERVICES=(postgres seaweedfs lakehouse-init iceberg-rest trino)
DEV_ENV='00000000-0000-4000-8000-000000000020'
EXPERIMENT='00000000-0000-4000-8000-000000000040'
SNAPSHOT_TABLES=(
  lake.silver.events lake.silver.events_quarantine lake.silver.exposures lake.silver.orders
  lake.silver.config_changes lake.gold.pipeline_watermarks lake.gold.experiment_assignments
  lake.gold.experiment_user_metrics lake.gold.experiment_variant_stats
)

compose() {
  docker compose --profile lakehouse "$@"
}

trino_tsv() {
  compose exec -T trino trino --output-format TSV --execute "$1"
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# expect <label> <expected> <actual>
expect() {
  if [ "$2" != "$3" ]; then
    printf 'FAIL: %s\n--- expected\n%s\n--- actual\n%s\n' "$1" "$2" "$3" >&2
    exit 1
  fi
  echo "ok: $1"
}

# One sha256 per table, over its rows sorted, so row order does not matter.
snapshot() {
  local t
  for t in "${SNAPSHOT_TABLES[@]}"; do
    printf '%s %s\n' "${t}" "$(trino_tsv "SELECT * FROM ${t}" | LC_ALL=C sort | sha256sum | cut -d' ' -f1)"
  done
}

trap 'status=$?; [ "${status}" -ne 0 ] && echo "Pipeline e2e FAILED (exit ${status})" >&2; exit "${status}"' EXIT

echo "Starting ${SERVICES[*]}"
compose up -d --wait "${SERVICES[@]}"
for catalog in lake postgres; do
  for attempt in $(seq 1 30); do
    if trino_tsv "SHOW SCHEMAS FROM ${catalog}" >/dev/null 2>&1; then
      break
    fi
    [ "${attempt}" -eq 30 ] && fail "Trino catalog '${catalog}' did not answer"
    sleep 2
  done
done

pg_env() {
  compose exec -T postgres printenv "$1"
}
PG_USER="$(pg_env POSTGRES_USER)"
PG_DB="$(pg_env POSTGRES_DB)"
pg_port="$(compose port postgres 5432 | sed 's/.*://')"
seaweed_port="$(compose port seaweedfs 8333 | sed 's/.*://')"
export DATABASE_URL="postgres://${PG_USER}:$(pg_env POSTGRES_PASSWORD)@127.0.0.1:${pg_port}/${PG_DB}"
export LAKE_S3_ENDPOINT="http://127.0.0.1:${seaweed_port}"
# The e2e writes no audit rows of its own; extract every committed row at once.
export PIPELINE_AUDIT_LAG_MS=0

echo "Building, migrating and seeding"
pnpm --filter '@lever/pipeline...' run build
pnpm --filter @lever/db run db:migrate
pnpm --filter @lever/db run db:seed

RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
echo "Run id: ${RUN_ID}"
node services/pipeline/scripts/e2e-lake.ts seed "${RUN_ID}"

echo "Pipeline run 1"
pnpm --filter @lever/pipeline run pipeline:run
first="$(snapshot)"
echo "${first}"

echo "Pipeline run 2"
pnpm --filter @lever/pipeline run pipeline:run
second="$(snapshot)"
expect '002/AC-3.5: the second run leaves the silver and the gold identical' "${first}" "${second}"

echo "Checking this run's rows"
psql_scalar() {
  compose exec -T postgres psql -U "${PG_USER}" -d "${PG_DB}" -tAc "$1"
}
expect 'the order was marked loaded' 'loaded' \
  "$(psql_scalar "SELECT status FROM store_orders WHERE order_id = 'e2e-${RUN_ID}-o1'")"

expect '002/AC-3.1: the bronze holds each landing line once, after two runs' \
  "$(printf 'a\t10\nb\t2')" \
  "$(trino_tsv "SELECT regexp_extract(source_file, '([ab])\.ndjson\.gz$', 1), count(*)
    FROM lake.bronze.events_raw WHERE source_file LIKE '%/e2e-${RUN_ID}/%' GROUP BY 1 ORDER BY 1")"

expect '002/AC-3.2: the repeated event is in the silver once' '10' \
  "$(trino_tsv "SELECT count(*) FROM lake.silver.events WHERE user_id LIKE 'e2e-${RUN_ID}-%'")"

expect 'the invalid event is quarantined with its reason' '1' \
  "$(trino_tsv "SELECT count(*) FROM lake.silver.events_quarantine
    WHERE source_file LIKE '%/e2e-${RUN_ID}/%' AND reason = 'name: must be snake_case'")"

expect 'the clean order is in silver.orders, reduced to the state' \
  "$(printf 'e2e-%s-o1\te2e-%s-u1\t1500\tSP' "${RUN_ID}" "${RUN_ID}")" \
  "$(trino_tsv "SELECT order_id, user_id, total_cents, state FROM lake.silver.orders
    WHERE order_id = 'e2e-${RUN_ID}-o1'")"

expect 'the seed audit rows reached silver.config_changes' '1' \
  "$(trino_tsv "SELECT count(*) FROM lake.silver.config_changes
    WHERE id = '00000000-0000-4000-8000-000000000051'")"

expect 'gold assignments: u3 saw both variants and is excluded (002/AC-6.6)' \
  "$(printf 'u1\tone-page\tfalse\nu2\tmulti-step\tfalse\nu3\t\ttrue')" \
  "$(trino_tsv "SELECT regexp_extract(user_id, 'u[0-9]+$'), coalesce(variant_key, ''), is_excluded
    FROM lake.gold.experiment_assignments
    WHERE experiment_id = '${EXPERIMENT}' AND environment_id = '${DEV_ENV}'
      AND user_id LIKE 'e2e-${RUN_ID}-%' ORDER BY 1")"

# metric ids: ...60 conversion (purchase), ...61 mean (revenueCents), ...62 ratio
# (add_to_cart / product_view), ...63 conversion (checkout_error). u2's pre-exposure purchase of
# 700 is the covariate (002/AC-8.4); u1 has no history, so x = 0.
expect 'gold user metrics match the hand-computed values (002/FR-008)' \
  "$(printf '%s\n' \
    $'u1\t60\t1\t0\t\t' $'u1\t61\t1500\t0\t\t' $'u1\t62\t\t\t1\t2' $'u1\t63\t0\t0\t\t' \
    $'u2\t60\t0\t1\t\t' $'u2\t61\t0\t700\t\t' $'u2\t62\t\t\t0\t1' $'u2\t63\t0\t0\t\t')" \
  "$(trino_tsv "SELECT regexp_extract(user_id, 'u[0-9]+$'), substr(metric_id, 35),
      coalesce(cast(cast(y as bigint) as varchar), ''), coalesce(cast(cast(x as bigint) as varchar), ''),
      coalesce(cast(cast(num as bigint) as varchar), ''), coalesce(cast(cast(den as bigint) as varchar), '')
    FROM lake.gold.experiment_user_metrics
    WHERE experiment_id = '${EXPERIMENT}' AND environment_id = '${DEV_ENV}'
      AND user_id LIKE 'e2e-${RUN_ID}-%' ORDER BY 1, 2")"

stats_rows="$(trino_tsv "SELECT count(*) FROM lake.gold.experiment_variant_stats
  WHERE experiment_id = '${EXPERIMENT}' AND environment_id = '${DEV_ENV}'")"
expect 'gold variant stats: one row per variant and metric' '8' "${stats_rows}"

NAME="E2E Cliente ${RUN_ID}"
STREET="Rua Ficticia ${RUN_ID}"

echo "Scanning every lake table, decoded through Trino, for the customer's name and street"
# Positive control: the same dump of the source table must show both, or the check is blind.
source_dump="$(trino_tsv "SELECT * FROM postgres.public.store_orders WHERE order_id = 'e2e-${RUN_ID}-o1'")"
case "${source_dump}" in
  *"${NAME}"*"${STREET}"* | *"${STREET}"*"${NAME}"*) echo 'ok: control: the Trino dump shows the name and street in store_orders' ;;
  *) fail 'control: the Trino dump of store_orders does not show the name and street' ;;
esac
lake_tables=0
for schema in $(trino_tsv "SELECT schema_name FROM lake.information_schema.schemata WHERE schema_name <> 'information_schema'"); do
  for t in $(trino_tsv "SELECT table_name FROM lake.information_schema.tables WHERE table_schema = '${schema}'"); do
    lake_tables=$((lake_tables + 1))
    # Capture first so a failed query fails the check instead of passing it.
    table_dump="$(trino_tsv "SELECT * FROM lake.${schema}.${t}")" ||
      fail "002/AC-3.4: could not read lake.${schema}.${t}"
    case "${table_dump}" in
      *"${NAME}"* | *"${STREET}"*) fail "002/AC-3.4: lake.${schema}.${t} holds the customer's name or street" ;;
    esac
  done
done
[ "${lake_tables}" -ge 9 ] || fail "only ${lake_tables} lake table(s) scanned, expected at least 9"
echo "ok: 002/AC-3.4: none of the ${lake_tables} lake tables holds the customer's name or street"

echo "Scanning the bucket's raw objects (landing files, metadata) for the customer's name and street"
node services/pipeline/scripts/e2e-lake.ts scan "E2E Control ${RUN_ID}" "${NAME}" "${STREET}"
echo "ok: 002/AC-3.4: no object of the bucket holds the customer's name or street"

echo "Pipeline e2e passed (run ${RUN_ID})"
