import {
  apiKeys,
  createDb,
  environments,
  generateApiKey,
  projects,
  runMigrations,
  seed,
  type DbConnection,
} from '@lever/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestClient } from './client-helpers.js';
import { CollectorProcess } from './collector-process.js';
import { DecisionProcess } from './decision-process.js';
import { freePort } from './service-process.js';
import { POSTGRES_IMAGE } from './postgres-image.js';

/**
 * Contract with the real collector (sdk-events plan, D8): Postgres from Testcontainers (never a
 * mocked database), migrated and seeded, and `services/collector` built and run in a child
 * process. Config comes from the real decision service (seed: `checkout-layout` is running in
 * development); the contract under test is SDK to collector. Object storage is not started; the bronze write is the collector's own test (NFR-002).
 */
let container: StartedPostgreSqlContainer | undefined;
let database: DbConnection | undefined;
let collector: CollectorProcess | undefined;
let decision: DecisionProcess | undefined;
let apiKey: string;

beforeAll(async () => {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const databaseUrl = container.getConnectionUri();
  database = createDb(databaseUrl, { maxConnections: 2 });
  await runMigrations(database.db);
  await seed(database.db);

  const [environment] = await database.db
    .select({ id: environments.id })
    .from(environments)
    .innerJoin(projects, eq(projects.id, environments.projectId))
    .where(and(eq(projects.slug, 'demo-store'), eq(environments.key, 'development')));
  if (environment === undefined) throw new Error('seeded development environment not found');

  const generated = generateApiKey('development');
  await database.db.insert(apiKeys).values({
    environmentId: environment.id,
    name: 'sdk collector contract test',
    keyPrefix: generated.prefix,
    keyHash: generated.hash,
  });
  apiKey = generated.key;

  decision = new DecisionProcess(databaseUrl, await freePort());
  collector = new CollectorProcess(databaseUrl, await freePort());
  await Promise.all([decision.start(), collector.start()]);
}, 180_000);

afterAll(async () => {
  // Each step may be missing when beforeAll failed part-way; run all and keep the first error.
  const steps: (() => Promise<unknown> | undefined)[] = [
    () => collector?.stop(),
    () => decision?.stop(),
    () => database?.close(),
    () => container?.stop(),
  ];
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}, 60_000);

describe('contract with the real collector (US-1, FR-001)', () => {
  it('002/AC-1.1, 1.2: the real collector accepts every event the SDK sends', async () => {
    if (collector === undefined || decision === undefined) throw new Error('services not started');
    const { client, logger } = createTestClient(decision.url, {
      apiKey,
      events: { url: collector.url, flushIntervalMs: 50 },
    });
    expect(await client.ready()).toBe('ready');
    const user = { id: 'contract-user-1', attributes: { country: 'BR', device: 'mobile' } };

    client.track('page_view', user, { path: '/home' });
    client.track('add_to_cart', user, { sku: 'sku-1', quantity: 2, gift: false });
    client.track('purchase', user, { total: 99.9 });
    expect(client.getVariant('checkout-layout', user)).not.toBeNull();
    await client.flush();

    expect(client.getMetrics().events).toMatchObject({
      enqueued: 4,
      sent: 4,
      rejected: 0,
      dropped: 0,
      queueSize: 0,
    });
    expect(await collector.eventCount({ outcome: 'accepted' })).toBe(4);
    expect(await collector.eventCount({ outcome: 'accepted', type: 'track' })).toBe(3);
    expect(await collector.eventCount({ outcome: 'accepted', type: 'exposure' })).toBe(1);
    expect(await collector.eventCount({ outcome: 'rejected' })).toBe(0);
    expect(await collector.eventCount({ outcome: 'refused' })).toBe(0);
    expect(logger.at('warn')).toEqual([]);
    expect(logger.at('error')).toEqual([]);
  });
});
