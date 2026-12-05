import {
  apiKeys,
  createDb,
  environments,
  generateApiKey,
  projects,
  type Database,
} from '@lever/db';
import type { EnvironmentKey } from '@lever/schemas';
import { ApiKeyStore, createDbApiKeySource } from '@lever/service-kit';
import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import pino from 'pino';
import { afterAll, inject } from 'vitest';

export const silentLogger: FastifyBaseLogger = pino({ level: 'silent' });

/** Connects to the shared test database and closes the pool after the file. */
export function useTestDb(): Database {
  const { db, close } = createDb(inject('databaseUrl'), { maxConnections: 4 });
  afterAll(close);
  return db;
}

export interface SeededEnvironment {
  environmentId: string;
  projectId: string;
}

export async function seededEnvironment(
  db: Database,
  key: EnvironmentKey,
): Promise<SeededEnvironment> {
  const [row] = await db
    .select({ environmentId: environments.id, projectId: projects.id })
    .from(environments)
    .innerJoin(projects, eq(projects.id, environments.projectId))
    .where(and(eq(projects.slug, 'demo-store'), eq(environments.key, key)));
  if (row === undefined) throw new Error(`seeded environment ${key} not found`);
  return row;
}

/** Creates an API key for an environment and returns the full key. */
export async function createApiKey(
  db: Database,
  environmentId: string,
  environment: EnvironmentKey,
): Promise<{ id: string; key: string }> {
  const generated = generateApiKey(environment);
  const [row] = await db
    .insert(apiKeys)
    .values({ environmentId, name: 'test', keyPrefix: generated.prefix, keyHash: generated.hash })
    .returning({ id: apiKeys.id });
  if (row === undefined) throw new Error('api key not inserted');
  return { id: row.id, key: generated.key };
}

export function bearer(key: string): { authorization: string } {
  return { authorization: `Bearer ${key}` };
}

export function createDbApiKeys(db: Database): ApiKeyStore {
  return new ApiKeyStore({ source: createDbApiKeySource(db), logger: silentLogger, ttlMs: 60_000 });
}
