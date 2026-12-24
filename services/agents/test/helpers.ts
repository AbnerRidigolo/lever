import { randomUUID } from 'node:crypto';

import {
  createDb,
  environments,
  experimentEnvironments,
  experiments,
  experimentVariants,
  projectMembers,
  projects,
  users,
  type Database,
} from '@lever/db';
import type { ProjectRole } from '@lever/schemas';
import type { FastifyBaseLogger } from 'fastify';
import pino from 'pino';
import { afterAll, inject } from 'vitest';

export const HOOK_TIMEOUT_MS = 240_000;

export const silentLogger: FastifyBaseLogger = pino({ level: 'silent' });

export const SERVICE_TOKEN = 'fictitious-agents-service-token-0123456789';

export function userHeaders(userId: string): Record<string, string> {
  return { authorization: `Bearer ${SERVICE_TOKEN}`, 'x-lever-user-id': userId };
}

function useDb(url: 'adminDatabaseUrl' | 'agentsDatabaseUrl', maxConnections: number): Database {
  const { db, close } = createDb(inject(url), { maxConnections });
  afterAll(close, HOOK_TIMEOUT_MS);
  return db;
}

/** Administrator connection: creates fixtures, never used by the code under test. */
export const useAdminDb = (): Database => useDb('adminDatabaseUrl', 2);

/** The login the service uses in production (AC-4.5). */
export const useServiceDb = (maxConnections = 6): Database =>
  useDb('agentsDatabaseUrl', maxConnections);

/** The only row of a query that must return one. */
export function one<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}`);
  return row;
}

export interface TestProject {
  projectId: string;
  developmentId: string;
  productionId: string;
  experimentId: string;
}

/** A project of its own with both environments and one running experiment (synthetic data). */
export async function createTestProject(db: Database): Promise<TestProject> {
  const suffix = randomUUID().slice(0, 8);
  const { id: projectId } = one(
    await db
      .insert(projects)
      .values({ name: `Agents ${suffix}`, slug: `agents-${suffix}` })
      .returning({ id: projects.id }),
  );
  const environmentId = async (key: 'development' | 'production') =>
    one(await db.insert(environments).values({ projectId, key }).returning({ id: environments.id }))
      .id;
  const developmentId = await environmentId('development');
  const productionId = await environmentId('production');
  const experimentId = await createExperiment(db, { projectId, developmentId });
  return { projectId, developmentId, productionId, experimentId };
}

export async function createExperiment(
  db: Database,
  where: { projectId: string; developmentId: string },
): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const { id } = one(
    await db
      .insert(experiments)
      .values({
        projectId: where.projectId,
        key: `exp-${suffix}`,
        hypothesis: 'A shorter form converts more.',
        status: 'running',
        salt: `salt-${suffix}`,
        startedAt: new Date('2026-11-01T00:00:00.000Z'),
      })
      .returning({ id: experiments.id }),
  );
  await db.insert(experimentVariants).values([
    { experimentId: id, key: 'control', weightBps: 5_000, isControl: true },
    { experimentId: id, key: 'treatment', weightBps: 5_000, isControl: false },
  ]);
  await db
    .insert(experimentEnvironments)
    .values({ experimentId: id, environmentId: where.developmentId, status: 'running' });
  return id;
}

/** A synthetic user, member of the project when `role` is given. */
export async function createUser(
  db: Database,
  projectId?: string,
  role?: ProjectRole,
): Promise<string> {
  const { id } = one(
    await db
      .insert(users)
      .values({ email: `user-${randomUUID()}@example.test`, name: 'Synthetic user' })
      .returning({ id: users.id }),
  );
  if (projectId !== undefined && role !== undefined) {
    await db.insert(projectMembers).values({ projectId, userId: id, role });
  }
  return id;
}
