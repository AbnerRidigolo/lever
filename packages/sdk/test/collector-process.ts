import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { ServiceProcess } from './service-process.js';

const require = createRequire(import.meta.url);

/** `services/collector/dist/main.js`, built by Turbo before the tests (`^build`, sdk-events D8). */
export const COLLECTOR_MAIN = join(
  dirname(require.resolve('@lever/collector/package.json')),
  'dist',
  'main.js',
);

/**
 * The real collector as a child process (sdk-events D8). The `LAKE_*` values are the fictitious
 * ones of `.env.example`: no object storage runs, so writes to the bronze fail and are retried by
 * the collector. That does not affect what the contract checks (what the collector accepts).
 */
export class CollectorProcess extends ServiceProcess {
  constructor(databaseUrl: string, port: number) {
    super({
      label: 'collector',
      main: COLLECTOR_MAIN,
      port,
      env: {
        DATABASE_URL: databaseUrl,
        COLLECTOR_HOST: '127.0.0.1',
        COLLECTOR_PORT: String(port),
        LOG_LEVEL: 'warn',
        LAKE_S3_ENDPOINT: 'http://127.0.0.1:1',
        LAKE_S3_ACCESS_KEY: 'lever-local-access-key',
        LAKE_S3_SECRET_KEY: 'lever-local-secret-key',
        LAKE_S3_REGION: 'us-east-1',
        LAKE_BUCKET: 'lever-lake',
      },
    });
  }

  /** Sum of `lever_collector_events_total` for the label subset, read from `/metrics`. */
  async eventCount(labels: Record<string, string>): Promise<number> {
    const text = await (await fetch(`${this.url}/metrics`)).text();
    let total = 0;
    for (const line of text.split('\n')) {
      if (!line.startsWith('lever_collector_events_total{')) continue;
      const open = line.indexOf('{');
      const close = line.lastIndexOf('}');
      const present = new Map(
        [...line.slice(open + 1, close).matchAll(/(\w+)="([^"]*)"/g)].map(
          (match) => [match[1], match[2]] as const,
        ),
      );
      if (Object.entries(labels).every(([key, value]) => present.get(key) === value)) {
        total += Number(line.slice(close + 1).trim());
      }
    }
    return total;
  }
}
