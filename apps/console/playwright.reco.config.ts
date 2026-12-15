import { existsSync } from 'node:fs';

import { defineConfig, devices } from '@playwright/test';
import { z } from 'zod';

// Console step of the reco-model end-to-end run (spec 003, 003/AC-6.5; plan-quality T6, D5). Run
// only by infra/lakehouse/reco-e2e.sh with RECO_AUTHOR_READY=1: the results need the author's
// assignment, features, ranking and statistics. The console reads the database the pipeline and
// the analysis wrote (RECO_E2E_DATABASE_URL), not the lever_e2e database of playwright.config.ts.
const ENV_FILE = '../../.env';
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const RECO_E2E_DATABASE_URL = z
  .url({ protocol: /^postgres(?:ql)?$/ })
  .parse(process.env.RECO_E2E_DATABASE_URL);
const CONSOLE_URL = 'http://localhost:3100';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['reco-results.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: CONSOLE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next start --port 3100',
      url: `${CONSOLE_URL}/login`,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: RECO_E2E_DATABASE_URL,
        AUTH_URL: CONSOLE_URL,
        AUTH_TRUST_HOST: 'true',
      },
    },
  ],
});
