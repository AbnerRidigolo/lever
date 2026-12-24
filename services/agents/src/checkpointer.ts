import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type { FastifyBaseLogger } from 'fastify';
import pg from 'pg';

import { describeError } from './errors.js';

const SCHEMA = 'langgraph';
const MAX_CONNECTIONS = 3;

export interface Checkpointer {
  saver: BaseCheckpointSaver;
  close: () => Promise<void>;
}

/**
 * LangGraph checkpoints in Postgres (AC-5.5). The official package only works with `pg`, so it
 * has a small pool of its own beside the one of Drizzle, with the same login (plan D15). The
 * tables come from migration 0006 and `setup()` is never called: the login cannot create tables.
 */
export function createCheckpointer(options: {
  url: string;
  logger: FastifyBaseLogger;
}): Checkpointer {
  const pool = new pg.Pool({ connectionString: options.url, max: MAX_CONNECTIONS });
  // Without a listener, an idle connection dropped by the server would crash the process.
  pool.on('error', (error) => {
    options.logger.error({ error: describeError(error) }, 'idle checkpointer connection failed');
  });
  return {
    saver: new PostgresSaver(pool, undefined, { schema: SCHEMA }),
    close: () => pool.end(),
  };
}
