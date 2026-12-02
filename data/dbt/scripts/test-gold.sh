#!/usr/bin/env bash
# Tests of the gold (dbt) against the local stack. Run from the repository root:
#   bash data/dbt/scripts/test-gold.sh
# Needs the `lakehouse` services up (Trino, Iceberg REST, SeaweedFS). Uses only the schema
# lake.gold_golden (target `golden`), which it drops at the end; the real gold is not touched.
#   1. 002/FR-008, AC-6.5, AC-6.6, AC-8.4, AC-3.7: `dbt build` on the golden seeds passes,
#      golden tests included (aggregates compared with values computed by hand).
#   2. 002/AC-3.5: a second build gives the same experiment_variant_stats, row by row.
#   3. 002/AC-3.6: with a seed that has a duplicate key on purpose, `dbt build` fails and
#      the gold models downstream are skipped.
# Never removes volumes.
set -euo pipefail

compose() {
  docker compose --profile lakehouse "$@"
}

dbt() {
  compose run --rm --no-deps dbt "$@"
}

trino_sql() {
  compose exec -T trino trino --execute "$1"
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
  [ "${status}" -ne 0 ] && echo "Gold tests FAILED (exit ${status})" >&2
  exit "${status}"
}
trap cleanup EXIT

GOLDEN=(--target golden --exclude 'source:*')
STATS='SELECT * FROM lake.gold_golden.experiment_variant_stats ORDER BY experiment_id, environment_id, variant_key, metric_id'

echo "1. golden build"
dbt build "${GOLDEN[@]}" --vars '{golden: true}' || fail 'golden build failed'
first=$(trino_sql "${STATS}")
[ -n "${first}" ] || fail 'experiment_variant_stats is empty'

echo "2. rebuild gives the same rows (002/AC-3.5)"
dbt build "${GOLDEN[@]}" --vars '{golden: true}' || fail 'second golden build failed'
[ "$(trino_sql "${STATS}")" = "${first}" ] || fail 'rebuild changed experiment_variant_stats'

echo "3. a seed with a duplicate key stops the build (002/AC-3.6)"
trino_sql 'DROP TABLE IF EXISTS lake.gold_golden.experiment_assignments' >/dev/null
if output=$(dbt build "${GOLDEN[@]}" --vars '{golden: true, ac_3_6_broken_seed: true}' 2>&1); then
  echo "${output}"
  fail 'dbt build passed with a duplicate key'
fi
echo "${output}" | grep -q 'FAIL 1 unique_combination_golden_experiment_variants_broken' \
  || { echo "${output}"; fail 'the duplicate key test did not fail'; }
if trino_sql 'SELECT 1 FROM lake.gold_golden.experiment_assignments LIMIT 1' >/dev/null 2>&1; then
  fail 'experiment_assignments was built despite the failing test'
fi

echo "Gold tests passed"
