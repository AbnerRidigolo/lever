// Load tests of the recommendation service (spec 003), locally:
//   NFR-001: p99 under 50 ms and p50 under 15 ms at 200 requests/s with K = 200 candidates;
//   NFR-006: zero 5xx answers at 200 requests/s while a model version changes status.
// Plan: specs/003-recomendacao/plan-recommendation.md (T7, D9). How to run: infra/k6/README.md.
//
//   k6 run -e SCENARIO=load infra/k6/recommendation.js     (NFR-001)
//   k6 run -e SCENARIO=reload infra/k6/recommendation.js   (NFR-006, change the registry meanwhile)
//
// The API key is read from the LEVER_API_KEY environment variable of the shell (not from `-e`,
// so it stays out of the command line) and is never printed or written by this script.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';

const SCENARIOS = ['load', 'reload'];
const SCENARIO = __ENV.SCENARIO || 'load';
const BASE_URL = (__ENV.RECOMMENDATION_URL || 'http://localhost:4300').replace(/\/$/, '');
const API_KEY = __ENV.LEVER_API_KEY || '';
// The NFR-001/NFR-006 target. Overridable only for quick smoke runs; measurements use the defaults.
const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || (SCENARIO === 'reload' ? '120s' : '60s');
const WARMUP_RATE = Number(__ENV.WARMUP_RATE || 50);
const WARMUP = __ENV.WARMUP || '15s';
const RESULTS_DIR = __ENV.RESULTS_DIR || 'infra/k6/results';
// Synthetic user ids (AGENTS.md: no real data). Users with online features take the model path;
// the others get the cold-start fallback, which `reco_fallback_rate` makes visible.
const USER_PREFIX = __ENV.USER_PREFIX || 'user-';
const USER_COUNT = Number(__ENV.USER_COUNT || 1000);
// Optional: the variant's model version (AC-6.2). Without it the production pair answers.
const MODEL_VERSION = __ENV.MODEL_VERSION || '';
const SLOTS = ['home', 'product_page'];

if (!SCENARIOS.includes(SCENARIO)) {
  throw new Error(`SCENARIO must be one of ${SCENARIOS.join(', ')}; got "${SCENARIO}"`);
}

const serverErrors = new Counter('reco_server_errors');
const fallbackRate = new Rate('reco_fallback_rate');

function arrivalRate(rate, duration, startTime) {
  return {
    executor: 'constant-arrival-rate',
    rate,
    timeUnit: '1s',
    duration,
    startTime,
    preAllocatedVUs: 50,
    maxVUs: 200,
    exec: 'recommend',
  };
}

// Only the "measure" scenario counts; the warm-up lets the JIT and the caches settle first.
const MEASURED = '{scenario:measure}';

const THRESHOLDS = {
  load: {
    [`http_req_duration${MEASURED}`]: ['p(99)<50', 'p(50)<15'],
    [`http_req_failed${MEASURED}`]: ['rate<0.001'],
    [`dropped_iterations${MEASURED}`]: ['count==0'],
    [`checks${MEASURED}`]: ['rate>0.999'],
  },
  reload: {
    // NFR-006: not a single 5xx (nor any other failure) while the version changes.
    [`reco_server_errors${MEASURED}`]: ['count==0'],
    [`http_req_failed${MEASURED}`]: ['rate==0'],
    [`dropped_iterations${MEASURED}`]: ['count==0'],
    // Loose bound, there only so the latency during the reload is computed and reported.
    [`http_req_duration${MEASURED}`]: ['p(99)<1000'],
  },
};

export const options = {
  scenarios: {
    warmup: arrivalRate(WARMUP_RATE, WARMUP, '0s'),
    measure: arrivalRate(RATE, DURATION, WARMUP),
  },
  thresholds: THRESHOLDS[SCENARIO],
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function headers() {
  return { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json' };
}

function body(userId) {
  const payload = {
    userId,
    slot: SLOTS[Math.floor(Math.random() * SLOTS.length)],
    limit: 8,
  };
  if (MODEL_VERSION !== '') payload.modelVersion = MODEL_VERSION;
  return JSON.stringify(payload);
}

function fallbackOf(response) {
  try {
    return response.json('fallback');
  } catch {
    return undefined;
  }
}

export function setup() {
  if (API_KEY === '') {
    exec.test.abort(
      'LEVER_API_KEY is not set. Create one with: pnpm --filter @lever/decision api-key:create -- --env development --name k6',
    );
  }
  // One probe request, so a broken setup fails fast instead of producing a meaningless report.
  const probe = http.post(`${BASE_URL}/v1/recommendations`, body(`${USER_PREFIX}1`), {
    headers: headers(),
  });
  if (probe.status !== 200) {
    exec.test.abort(`probe request to ${BASE_URL} answered ${probe.status}; expected 200`);
  }
}

export function recommend() {
  const userId = `${USER_PREFIX}${1 + Math.floor(Math.random() * USER_COUNT)}`;
  const response = http.post(`${BASE_URL}/v1/recommendations`, body(userId), {
    headers: headers(),
    tags: { name: 'POST /v1/recommendations' },
  });
  if (response.status >= 500) serverErrors.add(1);
  const fallback = fallbackOf(response);
  fallbackRate.add(fallback !== null && fallback !== undefined);
  check(response, {
    'status is 200': (r) => r.status === 200,
    'body has items': (r) => {
      try {
        return Array.isArray(r.json('items'));
      } catch {
        return false;
      }
    },
  });
}

function metricValue(data, name, stat) {
  const metric = data.metrics[name];
  return metric === undefined ? undefined : metric.values[stat];
}

function format(value, unit) {
  return value === undefined ? 'n/a' : `${value.toFixed(2)}${unit}`;
}

export function handleSummary(data) {
  const duration = `http_req_duration${MEASURED}`;
  const failed = `http_req_failed${MEASURED}`;
  const dropped = `dropped_iterations${MEASURED}`;
  const thresholds = Object.entries(data.metrics)
    .filter(([, metric]) => metric.thresholds !== undefined)
    .flatMap(([name, metric]) =>
      Object.entries(metric.thresholds).map(
        ([expression, result]) => `  ${result.ok ? 'PASS' : 'FAIL'}  ${name}: ${expression}`,
      ),
    );
  if ((metricValue(data, 'iterations', 'count') ?? 0) === 0) {
    // Aborted in setup(): thresholds without data pass vacuously, so they are not printed.
    return {
      stdout: `\nLever recommendation load test: scenario "${SCENARIO}" measured no requests (see the error above).\n`,
    };
  }
  const lines = [
    '',
    `Lever recommendation load test: scenario "${SCENARIO}" at ${RATE} req/s for ${DURATION} (after ${WARMUP} warm-up)`,
    `  target: ${BASE_URL}`,
    `  latency (measured phase): p50 ${format(metricValue(data, duration, 'med'), ' ms')}, p95 ${format(metricValue(data, duration, 'p(95)'), ' ms')}, p99 ${format(metricValue(data, duration, 'p(99)'), ' ms')}, max ${format(metricValue(data, duration, 'max'), ' ms')}`,
    `  failed requests: ${format((metricValue(data, failed, 'rate') ?? 0) * 100, ' %')}, 5xx: ${metricValue(data, 'reco_server_errors', 'count') ?? 0}, dropped iterations: ${metricValue(data, dropped, 'count') ?? 0}`,
    `  fallback answers: ${format((metricValue(data, 'reco_fallback_rate', 'rate') ?? 0) * 100, ' %')} (cold start or error; NFR-001 is only meaningful when this is low)`,
    'Thresholds:',
    ...thresholds,
    '',
  ];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    stdout: lines.join('\n'),
    [`${RESULTS_DIR}/recommendation-${SCENARIO}-${stamp}.json`]: JSON.stringify(data, null, 2),
  };
}
