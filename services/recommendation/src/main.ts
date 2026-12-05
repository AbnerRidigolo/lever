import { randomUUID } from 'node:crypto';

import { createDb } from '@lever/db';
import { ApiKeyStore, createDbApiKeySource, createLogger, withTimeout } from '@lever/service-kit';

import { buildApp } from './app.js';
import { loadRecommendationEnv } from './env.js';
import { createMetrics } from './metrics.js';

const env = loadRecommendationEnv();
const logger = createLogger('lever-recommendation', env.LOG_LEVEL);
const database = createDb(env.DATABASE_URL);

const apiKeys = new ApiKeyStore({
  source: createDbApiKeySource(database.db),
  logger,
  ttlMs: env.API_KEY_CACHE_TTL_MS,
});

// The model flow arrives with the registry (T5); until then every answer is an empty fallback.
const app = buildApp({
  logger,
  apiKeys,
  metrics: createMetrics(),
  recommend: () =>
    Promise.resolve({
      recommendationId: randomUUID(),
      modelVersion: 'popularity',
      fallback: 'error',
      items: [],
    }),
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
    await withTimeout(database.close(), 5_000, 'closing the database pool');
  } catch (error) {
    logger.error({ err: error }, 'error during shutdown');
    process.exitCode = 1;
  }
}

process.once('SIGINT', (signal) => void shutdown(signal));
process.once('SIGTERM', (signal) => void shutdown(signal));

try {
  await app.listen({ host: env.RECOMMENDATION_HOST, port: env.RECOMMENDATION_PORT });
} catch (error) {
  logger.fatal({ err: error }, 'failed to start');
  process.exitCode = 1;
  await shutdown('startup-failure');
}
