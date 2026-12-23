import { parseEnv } from '@lever/schemas';

import { agentsLoginEnvSchema, ensureAgentsLogin, parseAgentsLogin } from '../agents-login.js';
import { createDb } from '../client.js';
import { loadDbEnv } from '../env.js';
import { logger } from '../logger.js';

// Runs with the administrator DATABASE_URL; AGENTS_DATABASE_URL names the login to create.
const env = loadDbEnv();
const { AGENTS_DATABASE_URL } = parseEnv(agentsLoginEnvSchema, process.env);
const credentials = parseAgentsLogin(AGENTS_DATABASE_URL);
const { db, close } = createDb(env.DATABASE_URL, { maxConnections: 1 });

try {
  await ensureAgentsLogin(db, credentials);
  logger.info({ role: credentials.user }, 'agents login ready');
} catch (error) {
  logger.error({ err: error }, 'agents login failed');
  process.exitCode = 1;
} finally {
  await close();
}
