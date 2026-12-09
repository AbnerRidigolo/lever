import { createDb, runMigrations, type Database } from '@lever/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll } from 'vitest';

// Same image as infra/docker-compose.yml.
const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.7-pg17-trixie';

/**
 * A real, migrated Postgres for one test file (never a mock, see AGENTS.md). Started per file
 * rather than in a global setup, so the unit tests keep running without Docker.
 */
export function startTestDb(): { db: () => Database; url: () => string } {
  let container: StartedPostgreSqlContainer | undefined;
  let connection: ReturnType<typeof createDb> | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
    connection = createDb(container.getConnectionUri(), { maxConnections: 4 });
    await runMigrations(connection.db);
  }, 180_000);

  afterAll(async () => {
    await connection?.close();
    await container?.stop();
    // Docker's stop grace period alone can reach vitest's 10 s default on a busy runner.
  }, 60_000);

  return {
    db() {
      if (connection === undefined) throw new Error('test database not started');
      return connection.db;
    },
    url() {
      if (container === undefined) throw new Error('test database not started');
      return container.getConnectionUri();
    },
  };
}
