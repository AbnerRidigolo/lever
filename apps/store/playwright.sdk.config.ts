import { existsSync } from 'node:fs';

import { defineConfig, devices } from '@playwright/test';

const ENV_FILE = '../../.env';
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const {
  COLLECTOR_URL,
  DECISION_URL,
  E2E_API_KEY,
  SDK_E2E_DATABASE_URL,
  STORE_NO_EVENTS_URL,
  STORE_URL,
  TAP_URL,
} = await import('./e2e/sdk/env');

// Both stores are the same build, with the same decision service and database; only the one on
// 3102 sends events (LEVER_COLLECTOR_URL), through the recording proxy to the real collector.
const STORE_ENV = {
  STORE_SESSION_SECRET: 'e2e-fictitious-session-secret',
  LEVER_ADAPTER: 'sdk',
  LEVER_DECISION_URL: DECISION_URL,
  LEVER_API_KEY: E2E_API_KEY,
  // Orders are written to store_orders, migrated by e2e/prepare.ts (store-002 D6).
  DATABASE_URL: SDK_E2E_DATABASE_URL,
  LEVER_STUB_OVERRIDES: '',
  LOG_LEVEL: 'warn',
  // As in `pnpm start`: the store flushes its event queue on SIGTERM (store-002 D8).
  NEXT_MANUAL_SIG_HANDLE: '1',
};

// E2E with the real @lever/sdk and decision service (store plan, T12). Run through
// `pnpm test:e2e:sdk`, which recreates the lever_store_e2e database first (e2e/prepare.ts).
export default defineConfig({
  testDir: './e2e/sdk',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: STORE_URL, trace: 'retain-on-failure', locale: 'pt-BR' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], locale: 'pt-BR' } }],
  webServer: [
    {
      command: 'node ../../services/decision/dist/main.js',
      url: `${DECISION_URL}/healthz`,
      reuseExistingServer: false,
      env: { DATABASE_URL: SDK_E2E_DATABASE_URL, DECISION_PORT: '4102', LOG_LEVEL: 'warn' },
    },
    {
      // Validates the API key against the same database. The lake endpoint points to a port
      // nobody listens on: the E2E events must not reach the bronze layer of a local lakehouse
      // (the seed environment ids are fixed, so they would mix with real development events).
      command: 'node ../../services/collector/dist/main.js',
      url: `${COLLECTOR_URL}/healthz`,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: SDK_E2E_DATABASE_URL,
        COLLECTOR_HOST: '127.0.0.1',
        COLLECTOR_PORT: '4103',
        LOG_LEVEL: 'silent',
        LAKE_S3_ENDPOINT: 'http://127.0.0.1:9',
        COLLECTOR_SINK_WRITE_TIMEOUT_MS: '500',
        COLLECTOR_SHUTDOWN_FLUSH_MS: '500',
      },
    },
    {
      command: 'node node_modules/tsx/dist/cli.mjs e2e/sdk/collector-tap.ts',
      url: `${TAP_URL}/__health`,
      reuseExistingServer: false,
      env: { TAP_PORT: '4104', TAP_UPSTREAM: COLLECTOR_URL },
    },
    {
      command: 'node node_modules/next/dist/bin/next start --port 3102',
      url: `${STORE_URL}/metrics`,
      reuseExistingServer: false,
      env: { ...STORE_ENV, LEVER_COLLECTOR_URL: TAP_URL },
    },
    {
      command: 'node node_modules/next/dist/bin/next start --port 3103',
      url: `${STORE_NO_EVENTS_URL}/metrics`,
      reuseExistingServer: false,
      env: STORE_ENV,
    },
  ],
});
