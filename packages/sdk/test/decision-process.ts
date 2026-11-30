import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { freePort, ServiceProcess } from './service-process.js';

export { freePort };

const require = createRequire(import.meta.url);

/** `services/decision/dist/main.js`, built by Turbo before the tests (`^build`, sdk plan D12). */
export const DECISION_MAIN = join(
  dirname(require.resolve('@lever/decision/package.json')),
  'dist',
  'main.js',
);

/** The real decision service as a child process (sdk plan, D12). */
export class DecisionProcess extends ServiceProcess {
  constructor(databaseUrl: string, port: number) {
    super({
      label: 'decision service',
      main: DECISION_MAIN,
      port,
      env: {
        DATABASE_URL: databaseUrl,
        DECISION_HOST: '127.0.0.1',
        DECISION_PORT: String(port),
        LOG_LEVEL: 'warn',
      },
    });
  }
}
