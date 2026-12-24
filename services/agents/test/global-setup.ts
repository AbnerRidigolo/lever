import { createDb, ensureAgentsLogin, runMigrations, seed } from '@lever/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

import { POSTGRES_IMAGE } from './postgres-image.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Administrator connection, only for fixtures. */
    adminDatabaseUrl: string;
    /** Login of the service, a member of `lever_agents` (AC-4.5). */
    agentsDatabaseUrl: string;
  }
}

const AGENTS_LOGIN = { user: 'lever_agents_app', password: 'fictitious-test-password' };

let container: StartedPostgreSqlContainer | undefined;

/** One real Postgres for the suite (never a mock, see AGENTS.md), migrated and seeded. */
export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE).withStartupTimeout(240_000).start();
  const adminDatabaseUrl = container.getConnectionUri();

  const { db, close } = createDb(adminDatabaseUrl, { maxConnections: 1 });
  try {
    await runMigrations(db);
    await seed(db);
    await ensureAgentsLogin(db, AGENTS_LOGIN);
  } finally {
    await close();
  }

  const agentsUrl = new URL(adminDatabaseUrl);
  agentsUrl.username = AGENTS_LOGIN.user;
  agentsUrl.password = AGENTS_LOGIN.password;
  project.provide('adminDatabaseUrl', adminDatabaseUrl);
  project.provide('agentsDatabaseUrl', agentsUrl.toString());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
