#!/usr/bin/env bash
# End-to-end run of the reco-model experiment up to the gold (spec 003, 003/AC-6.5, FR-011;
# plan-quality T6, D5). Run from the repository root: bash infra/lakehouse/reco-e2e.sh
# Needs Docker, pnpm (dependencies installed) and the lever-spark and lever-dbt images.
#
#   1. Starts Postgres and the lakehouse profile, migrates and seeds the database.
#   2. Registers the ONNX test models test-v1 and test-v2 (plan-quality D4), associates them with
#      the variants v1 and v2 of reco-model and puts reco-model in `running` in development.
#   3. Starts services/decision, services/collector and services/recommendation on the host.
#   4. Runs scenarios/reco-model.json (sdk mode, a seed of its own so the run's users are new):
#      the history phase, then the experiment phase. Stops the collector, which flushes.
#   5. Runs `pnpm pipeline:run` twice and checks through Trino that, for this run's users:
#      - the silver events match the generator reports, by event name;
#      - the gold assignments of reco-model match the users per variant of the experiment report;
#      - lake.gold.reco_interactions has as many impressions and clicks as the report;
#      - the reco gold tables built (FR-011) and the second run left silver and gold identical.
#
# While packages/evaluation is the author's stub, the SDK assigns no one: the experiment phase
# exposes nobody and the expected per-variant counts are zero (decision recorded in
# plan-quality.md, open question 2). The checks compare with the reports, so they hold as they
# are once the assignment exists.
#
# With RECO_AUTHOR_READY=1 (the author's assignment, features, ranking and statistics exist) it
# also runs data/dbt/scripts/test-reco-gold.sh (online/offline parity, 003/AC-1.3) and the
# console E2E apps/console/e2e/reco-results.spec.ts (CTR per variant, 003/AC-6.5).
#
# The stack may hold other synthetic rows: assertions only look at this run's users, and the
# script deletes nothing. It never removes volumes. RECO_E2E_USERS sets the users (default 300).
set -euo pipefail

SERVICES=(postgres seaweedfs lakehouse-init iceberg-rest trino)
USERS="${RECO_E2E_USERS:-300}"
SNAPSHOT_TABLES=(
  lake.silver.events lake.silver.exposures lake.gold.experiment_assignments
  lake.gold.experiment_user_metrics lake.gold.experiment_variant_stats
  lake.gold.reco_interactions lake.gold.user_features lake.gold.product_features
)
WORK="$(mktemp -d)"
PIDS=()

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

snapshot() {
  local t
  for t in "${SNAPSHOT_TABLES[@]}"; do
    printf '%s %s\n' "${t}" "$(trino_tsv "SELECT * FROM ${t}" | LC_ALL=C sort | sha256sum | cut -d' ' -f1)"
  done
}

stop_services() {
  local pid
  for pid in "${PIDS[@]}"; do
    kill -TERM "${pid}" 2>/dev/null || true
  done
  for pid in "${PIDS[@]}"; do
    wait "${pid}" 2>/dev/null || true
  done
  PIDS=()
}

cleanup() {
  status=$?
  stop_services
  if [ "${status}" -ne 0 ]; then
    for log in "${WORK}"/*.log; do
      [ -f "${log}" ] && { echo "--- ${log}"; tail -n 40 "${log}"; } >&2
    done
    echo "Reco e2e FAILED (exit ${status})" >&2
  fi
  rm -rf "${WORK}"
  exit "${status}"
}
trap cleanup EXIT

# start_service <name> <port> <command...>: runs it in the background and waits for /healthz.
start_service() {
  local name=$1 port=$2
  shift 2
  "$@" >"${WORK}/${name}.log" 2>&1 &
  PIDS+=("$!")
  for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:${port}/healthz" >/dev/null; then
      echo "ok: ${name} is up on ${port}"
      return
    fi
    sleep 1
  done
  fail "${name} did not answer /healthz on ${port}"
}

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
export PIPELINE_AUDIT_LAG_MS=0
export LOG_LEVEL=warn
DECISION_PORT="${RECO_E2E_DECISION_PORT:-4510}"
COLLECTOR_PORT="${RECO_E2E_COLLECTOR_PORT:-4511}"
RECOMMENDATION_PORT="${RECO_E2E_RECOMMENDATION_PORT:-4512}"

echo "Building, migrating and seeding"
pnpm --filter '@lever/pipeline...' --filter '@lever/traffic...' --filter '@lever/decision...' \
  --filter '@lever/collector...' --filter '@lever/recommendation...' run build
pnpm --filter @lever/db run db:migrate
pnpm --filter @lever/db run db:seed

echo "Registering the test models and starting reco-model in development"
services/recommendation/node_modules/.bin/tsx --env-file-if-exists=.env \
  infra/lakehouse/reco-register-test-models.ts development in_experiment --start

RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
SEED=$((1000000 + $(od -An -N3 -tu4 /dev/urandom | tr -d ' ') % 8000000))
echo "Run id: ${RUN_ID}, seed ${SEED}, ${USERS} users"
API_KEY="$(pnpm --silent --filter @lever/decision run api-key:create -- --env development \
  --name "reco-e2e-${RUN_ID}" | grep -o 'lvr_dev_[A-Za-z0-9_-]*' | head -n 1)"
[ -n "${API_KEY}" ] || fail 'could not create an API key'
export LEVER_API_KEY="${API_KEY}"

echo "Starting decision, collector and recommendation"
start_service decision "${DECISION_PORT}" env DECISION_PORT="${DECISION_PORT}" \
  node --env-file-if-exists=.env services/decision/dist/main.js
start_service collector "${COLLECTOR_PORT}" env COLLECTOR_PORT="${COLLECTOR_PORT}" \
  node --env-file-if-exists=.env services/collector/dist/main.js
start_service recommendation "${RECOMMENDATION_PORT}" env \
  RECOMMENDATION_PORT="${RECOMMENDATION_PORT}" RECO_REGISTRY_POLL_MS=1000 \
  node --env-file-if-exists=.env services/recommendation/dist/main.js

SCENARIO="${WORK}/reco-e2e.json"
node -e '
  const fs = require("node:fs");
  const [source, target, seed, users] = process.argv.slice(1);
  const scenario = JSON.parse(fs.readFileSync(source, "utf8"));
  scenario.seed = Number(seed);
  scenario.users = Number(users);
  scenario.recommendation.variantModels = { v1: "test-v1", v2: "test-v2" };
  fs.writeFileSync(target, JSON.stringify(scenario));
' services/traffic/scenarios/reco-model.json "${SCENARIO}" "${SEED}" "${USERS}"

traffic() {
  env LEVER_DECISION_URL="http://127.0.0.1:${DECISION_PORT}" \
    LEVER_COLLECTOR_URL="http://127.0.0.1:${COLLECTOR_PORT}" \
    LEVER_RECOMMENDATION_URL="http://127.0.0.1:${RECOMMENDATION_PORT}" TRAFFIC_METRICS_PORT=0 \
    node --env-file-if-exists=.env services/traffic/dist/main.js --scenario "${SCENARIO}" "$@"
}
echo "Generator: history phase"
traffic --phase history --report "${WORK}/history.json" >"${WORK}/traffic-history.log"
echo "Generator: experiment phase"
traffic --phase experiment --report "${WORK}/experiment.json" >"${WORK}/traffic-experiment.log"
echo "Stopping the services (the collector flushes its buffer)"
stop_services

echo "Pipeline run 1"
pnpm --filter @lever/pipeline run pipeline:run
first="$(snapshot)"
echo "${first}"
echo "Pipeline run 2"
pnpm --filter @lever/pipeline run pipeline:run
second="$(snapshot)"
expect '002/AC-3.5: the second run leaves the silver and the gold identical' "${first}" "${second}"

# report <jq-like path in node>: reads both generator reports.
report() {
  node -e '
    const fs = require("node:fs");
    const [dir, what] = process.argv.slice(1);
    const h = JSON.parse(fs.readFileSync(`${dir}/history.json`, "utf8"));
    const e = JSON.parse(fs.readFileSync(`${dir}/experiment.json`, "utf8"));
    const lines = [];
    if (what === "events") {
      const sum = {};
      for (const r of [h, e]) for (const [k, v] of Object.entries(r.events.tracked)) sum[k] = (sum[k] ?? 0) + v;
      for (const k of Object.keys(sum).sort()) if (sum[k] > 0) lines.push(`${k}\t${sum[k]}`);
    } else if (what === "variants") {
      for (const k of Object.keys(e.users.byVariant).sort()) if (e.users.byVariant[k] > 0) lines.push(`${k}\t${e.users.byVariant[k]}`);
    } else if (what === "interactions") {
      if (e.reco.clicks > 0) lines.push(`reco_click\t${e.reco.clicks}`);
      if (e.reco.impressions > 0) lines.push(`reco_impression\t${e.reco.impressions}`);
    } else if (what === "summary") {
      lines.push(JSON.stringify({ users: e.users, reco: { sessions: e.reco.sessions, impressions: e.reco.impressions, clicks: e.reco.clicks } }));
    }
    process.stdout.write(lines.join("\n"));
  ' "${WORK}" "$1"
}
echo "Generator report: $(report summary)"
USERS_LIKE="syn\\_${SEED}\\_%"

expect '003/AC-6.5: the silver events of the run match the generator reports, by name' \
  "$(report events)" \
  "$(trino_tsv "SELECT name, count(*) FROM lake.silver.events
    WHERE event_type = 'track' AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'
    GROUP BY name ORDER BY name")"

# While packages/evaluation is the author's stub the SDK returns null for every user: nobody is
# exposed, no recommendation is requested, and every per-variant number must be exactly 0. The
# report says so (users.byVariant empty); then the checks below assert 0 explicitly. Once users
# are assigned, they compare the gold with the report.
ASSIGNED="$(node -e 'const e=require(process.argv[1]);process.stdout.write(String(Object.values(e.users.byVariant).reduce((a,b)=>a+b,0)))' "${WORK}/experiment.json")"
run_assignments="$(trino_tsv "SELECT count(*) FROM lake.gold.experiment_assignments
  WHERE experiment_key = 'reco-model' AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'")"
run_interactions="$(trino_tsv "SELECT count(*) FROM lake.gold.reco_interactions
  WHERE interaction IN ('reco_impression', 'reco_click') AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'")"
# 003/AC-6.5 per variant (plan-quality D5): impressions (den) and clicks (num) of reco-ctr for this
# run's users, by variant, from the gold user metrics. experiment_variant_stats aggregates every
# user of the experiment (not only this run), so it is checked for consistency with those rows.
run_ctr="$(trino_tsv "SELECT variant_key, sum(num), sum(den) FROM lake.gold.experiment_user_metrics
  WHERE experiment_key = 'reco-model' AND metric_key = 'reco-ctr'
    AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'
  GROUP BY variant_key ORDER BY variant_key")"
stats_vs_users() {
  trino_tsv "SELECT s.variant_key, s.sum_num, s.sum_den, u.num, u.den
    FROM lake.gold.experiment_variant_stats s
    JOIN (SELECT environment_id, variant_key, sum(num) AS num, sum(den) AS den
          FROM lake.gold.experiment_user_metrics
          WHERE experiment_key = 'reco-model' AND metric_key = 'reco-ctr'
          GROUP BY 1, 2) u
      ON u.environment_id = s.environment_id AND u.variant_key = s.variant_key
    WHERE s.experiment_key = 'reco-model' AND s.metric_key = 'reco-ctr'
      AND (s.sum_num <> u.num OR s.sum_den <> u.den)"
}

if [ "${ASSIGNED}" = "0" ]; then
  echo "note: evaluation stub: the SDK assigned no user, so every per-variant count must be 0"
  expect '003/AC-6.5 (evaluation stub): no reco-model assignment for this run' '0' "${run_assignments}"
  expect '003/AC-6.5 (evaluation stub): no showcase impression or click for this run' '0' "${run_interactions}"
  expect '003/AC-6.5 (evaluation stub): no reco-ctr rows per variant for this run' '' "${run_ctr}"
else
  expect '003/AC-6.5: the gold assignments of reco-model match the users per variant of the report' \
    "$(report variants)" \
    "$(trino_tsv "SELECT variant_key, count(*) FROM lake.gold.experiment_assignments
      WHERE experiment_key = 'reco-model' AND NOT is_excluded
        AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'
      GROUP BY variant_key ORDER BY variant_key")"
  expect '003/AC-6.5: lake.gold.reco_interactions has the impressions and clicks of the report' \
    "$(report interactions)" \
    "$(trino_tsv "SELECT interaction, count(*) FROM lake.gold.reco_interactions
      WHERE interaction IN ('reco_impression', 'reco_click')
        AND user_id LIKE '${USERS_LIKE}' ESCAPE '\\'
      GROUP BY interaction ORDER BY interaction")"
  # The report has totals, not per-variant reco counts: the per-variant gold must add up to them.
  expect '003/AC-6.5: reco-ctr clicks and impressions per variant add up to the report' \
    "$(node -e 'const e=require(process.argv[1]);process.stdout.write(`${e.reco.clicks}\t${e.reco.impressions}`)' "${WORK}/experiment.json")" \
    "$(printf '%s\n' "${run_ctr}" | awk -F'\t' '{n+=$2; d+=$3} END {printf "%d\t%d", n, d}')"
  echo "reco-ctr per variant (variant, clicks, impressions):"
  printf '%s\n' "${run_ctr}"
fi
expect '003/AC-6.5: experiment_variant_stats of reco-ctr equals the sum of its user metrics' '' \
  "$(stats_vs_users)"

for table in user_features product_features reco_interactions reco_data_through; do
  trino_tsv "SELECT count(*) FROM lake.gold.${table}" >/dev/null ||
    fail "003/FR-011: lake.gold.${table} was not built"
done
echo 'ok: 003/FR-011: the pipeline built the reco gold tables (features stay empty until the author writes them)'

if [ "${RECO_AUTHOR_READY:-0}" = "1" ]; then
  echo "RECO_AUTHOR_READY=1: online/offline parity and the console results"
  bash data/dbt/scripts/test-reco-gold.sh
  # The results come from the analysis step of pipeline:run (services/analysis, FR-012); the console
  # reads this stack's database.
  pnpm --filter @lever/console run build
  RECO_E2E_DATABASE_URL="${DATABASE_URL}" pnpm --filter @lever/console exec playwright test \
    -c playwright.reco.config.ts
else
  echo "skipped: parity (003/AC-1.3) and console results (003/AC-6.5) need RECO_AUTHOR_READY=1"
fi

echo "Reco e2e passed (run ${RUN_ID})"
