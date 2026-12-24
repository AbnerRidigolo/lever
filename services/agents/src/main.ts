import { createDb } from '@lever/db';
import { createLogger } from '@lever/service-kit';

import { buildApp } from './app.js';
import { loadAgentsEnv } from './env.js';
import { createLlmClient } from './llm/create.js';
import { assertPriced } from './llm/pricing.js';

const env = loadAgentsEnv();
const models = { report: env.AGENTS_MODEL_REPORT, fast: env.AGENTS_MODEL_FAST };
assertPriced(Object.values(models));

const logger = createLogger('lever-agents', env.LOG_LEVEL);
const database = createDb(env.AGENTS_DATABASE_URL);

const app = buildApp({
  logger,
  db: database.db,
  llm: createLlmClient(env),
  models,
  dailyBudgetUsd: env.AGENTS_DAILY_BUDGET_USD,
  tracePromptContent: env.AGENTS_TRACE_PROMPT_CONTENT,
  serviceToken: env.AGENTS_SERVICE_TOKEN,
  shutdownGraceMs: env.AGENTS_SHUTDOWN_GRACE_MS,
  // Provided by `agents-graphs`, with `createCheckpointer` for the memory of the chat.
  graphs: null,
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
    await database.close();
  } catch (error) {
    logger.error({ err: error }, 'error during shutdown');
    process.exitCode = 1;
  }
}

process.once('SIGINT', (signal) => void shutdown(signal));
process.once('SIGTERM', (signal) => void shutdown(signal));

try {
  await app.listen({ host: env.AGENTS_HOST, port: env.AGENTS_PORT });
} catch (error) {
  logger.fatal({ err: error }, 'failed to start');
  process.exitCode = 1;
  await shutdown('startup-failure');
}
