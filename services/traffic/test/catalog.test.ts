import {
  apiKeys,
  createDb,
  environments,
  generateApiKey,
  products,
  projects,
  runMigrations,
  seed,
} from '@lever/db';
import { productIdSchema, productSchema } from '@lever/schemas';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import pino from 'pino';

import { CatalogError, loadCatalog } from '../src/catalog.js';
import { loadTrafficEnv } from '../src/env.js';
import { createTrafficMetrics } from '../src/metrics.js';
import { runTraffic } from '../src/run.js';
import { FakeLeverClient } from './fake-client.js';
import { recoScenario } from './reco-fixtures.js';
import { POSTGRES_IMAGE } from './postgres-image.js';

let container: StartedPostgreSqlContainer;
let databaseUrl: string;
const key = generateApiKey('development');

beforeAll(async () => {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  databaseUrl = container.getConnectionUri();
  const { db, close } = createDb(databaseUrl, { maxConnections: 1 });
  try {
    await runMigrations(db);
    await seed(db);
    const [environment] = await db
      .select({ id: environments.id })
      .from(environments)
      .innerJoin(projects, eq(projects.id, environments.projectId))
      .where(and(eq(projects.slug, 'demo-store'), eq(environments.key, 'development')));
    if (environment === undefined) throw new Error('seeded development environment not found');
    await db.insert(apiKeys).values({
      environmentId: environment.id,
      name: 'traffic catalog test',
      keyPrefix: key.prefix,
      keyHash: key.hash,
    });
  } finally {
    await close();
  }
});

afterAll(async () => {
  await container.stop();
});

describe('loadCatalog', () => {
  it('003/AC-7.1: the generator reads the seeded catalog of about 2,000 products', async () => {
    const catalog = await loadCatalog(databaseUrl, key.key);
    expect(catalog.products.length).toBeGreaterThanOrEqual(1_900);
    expect(catalog.products.length).toBeLessThanOrEqual(2_100);
    expect(catalog.priceRange.minCents).toBeGreaterThan(0);
    expect(catalog.priceRange.maxCents).toBeGreaterThan(catalog.priceRange.minCents);
    expect(catalog.byId.get('prd-0001')?.productId).toBe('prd-0001');
  });

  it('the catalog is returned in productId order and every row passes productSchema', async () => {
    const catalog = await loadCatalog(databaseUrl, key.key);
    const ids = catalog.products.map((product) => product.productId);
    expect(ids).toEqual([...ids].sort());
    for (const product of catalog.products) {
      expect(productSchema.safeParse(product).success).toBe(true);
      expect(productIdSchema.parse(product.productId)).toBe(product.productId);
      expect(product.active).toBe(true);
    }
  });

  it('fails with CatalogError for an unknown or revoked api key', async () => {
    await expect(loadCatalog(databaseUrl, generateApiKey('development').key)).rejects.toThrow(
      CatalogError,
    );
  });

  it('003/AC-7.2: the history phase runs on the seeded catalog read through DATABASE_URL', async () => {
    const client = new FakeLeverClient(() => 'v1');
    const report = await runTraffic(
      recoScenario({ users: 20 }),
      'sdk',
      {
        env: loadTrafficEnv({ LEVER_API_KEY: key.key, DATABASE_URL: databaseUrl }),
        logger: pino({ level: 'silent' }),
        metrics: createTrafficMetrics(),
        createClient: () => Object.assign(client, { ready: () => Promise.resolve('ready') }),
      },
      'history',
    );
    expect(report.reco?.phase).toBe('history');
    expect(report.events.tracked.product_view).toBe(20 * 3);
    const viewed = client.calls.filter((call) => call.name === 'product_view');
    expect(viewed.some((call) => Number(String(call.properties?.productId).slice(4)) > 24)).toBe(
      true,
    );
  });

  it('fails with CatalogError when the project has no active products', async () => {
    const { db, close } = createDb(databaseUrl, { maxConnections: 1 });
    try {
      await db.update(products).set({ active: false });
    } finally {
      await close();
    }
    await expect(loadCatalog(databaseUrl, key.key)).rejects.toThrow(/no active products/);
  });
});
