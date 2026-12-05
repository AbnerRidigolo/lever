#!/usr/bin/env bash
# Tests of the recommendation gold (spec 003, plan-features D8b) against the local stack. Run
# from the repository root, after `pnpm install` and the build of @lever/db and @lever/pipeline:
#   bash data/dbt/scripts/test-reco-gold.sh
# Needs the `lakehouse` services up (Trino, Iceberg REST, SeaweedFS) and Postgres. Uses only the
# schema lake.gold_golden and a scratch database, both dropped at the end. Never removes volumes.
#   1. 003/AC-1.2, AC-1.5: `dbt build` on the golden seeds passes, golden_003_* tests included.
#   2. 002/AC-3.5: a second build gives the same reco tables, row by row.
#   3. 003/AC-1.3: features-sync loads the golden gold into a scratch database and a sample of 50
#      users and 50 products (ORDER BY key) is compared with the offline rows, zero tolerance.
#      Only with RECO_AUTHOR_READY=1: before the author writes the features every row has version
#      'unset', which the online load never publishes, so there is nothing to compare.
# TODO(quality-003): step 3 (parity) is not in CI; it belongs to the quality-003 worktree, once
# the author's features exist.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
PARITY_DB=lever_reco_parity
POSTGRES_USER=${POSTGRES_USER:-lever}
POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-lever-local-password}
POSTGRES_PORT=${POSTGRES_PORT:-5432}
TRINO_PORT=${TRINO_PORT:-8080}

compose() {
  docker compose --profile lakehouse "$@"
}

dbt() {
  compose run --rm --no-deps dbt "$@"
}

trino_sql() {
  compose exec -T trino trino --execute "$1"
}

psql_admin() {
  compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "$1"
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

cleanup() {
  local status=$?
  for table in $(trino_sql 'SHOW TABLES FROM lake.gold_golden' 2>/dev/null | tr -d '"'); do
    trino_sql "DROP TABLE IF EXISTS lake.gold_golden.${table}" >/dev/null 2>&1 || true
  done
  trino_sql 'DROP SCHEMA IF EXISTS lake.gold_golden' >/dev/null 2>&1 || true
  psql_admin "DROP DATABASE IF EXISTS ${PARITY_DB}" >/dev/null 2>&1 || true
  [ "${status}" -ne 0 ] && echo "Reco gold tests FAILED (exit ${status})" >&2
  exit "${status}"
}
trap cleanup EXIT

VARS='{golden: true}'
[ "${RECO_AUTHOR_READY:-0}" = 1 ] && VARS='{golden: true, features_author_ready: true}'
GOLDEN=(--target golden --exclude 'source:*' --vars "${VARS}")
snapshot() {
  trino_sql "SELECT * FROM lake.gold_golden.reco_interactions ORDER BY event_id"
  trino_sql "SELECT * FROM lake.gold_golden.ranker_training_set ORDER BY recommendation_id, position"
  trino_sql "SELECT environment_id, user_id, data_through, feature_schema_version,
    cast(features AS json) FROM lake.gold_golden.user_features ORDER BY environment_id, user_id"
  trino_sql "SELECT environment_id, product_id, data_through, feature_schema_version,
    cast(features AS json) FROM lake.gold_golden.product_features ORDER BY environment_id, product_id"
}

echo "1. golden build (003/AC-1.2, AC-1.5)"
dbt build "${GOLDEN[@]}" || fail 'golden build failed'
first=$(snapshot)
[ -n "${first}" ] || fail 'reco gold is empty'

echo "2. rebuild gives the same rows (002/AC-3.5)"
dbt build "${GOLDEN[@]}" || fail 'second golden build failed'
[ "$(snapshot)" = "${first}" ] || fail 'rebuild changed the reco gold'

if [ "${RECO_AUTHOR_READY:-0}" != 1 ]; then
  echo "3. parity skipped: author features not ready (set RECO_AUTHOR_READY=1)"
  echo "Reco gold tests passed"
  exit 0
fi

echo "3. online x offline parity on a sample (003/AC-1.3)"
psql_admin "DROP DATABASE IF EXISTS ${PARITY_DB}" >/dev/null
psql_admin "CREATE DATABASE ${PARITY_DB}" >/dev/null
DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:${POSTGRES_PORT}/${PARITY_DB}"
DATABASE_URL="${DATABASE_URL}" node "${ROOT}/packages/db/dist/cli/migrate.js"
# The golden environments (seeds/golden/golden_environments.csv), for the foreign keys.
compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${PARITY_DB}" -c "
  INSERT INTO projects (id, name, slug)
    VALUES ('20000000-0000-4000-8000-000000000001', 'Golden', 'golden');
  INSERT INTO environments (id, project_id, key) VALUES
    ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'development'),
    ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 'production');
" >/dev/null
DATABASE_URL="${DATABASE_URL}" TRINO_URL="http://127.0.0.1:${TRINO_PORT}" \
  PARITY_GOLD_SCHEMA=lake.gold_golden PARITY_SAMPLE=50 \
  node "${ROOT}/services/pipeline/dist/parity-check.js" || fail 'online and offline features differ'

echo "Reco gold tests passed"
