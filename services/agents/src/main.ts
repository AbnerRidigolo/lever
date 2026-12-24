import { createLogger } from '@lever/service-kit';

import { buildApp } from './app.js';
import { loadAgentsEnv } from './env.js';

const env = loadAgentsEnv();
const logger = createLogger('lever-agents', env.LOG_LEVEL);
const app = buildApp({ logger });

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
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
