import { randomUUID } from 'node:crypto';

import { productFeaturesOnline, storeOrders, userFeaturesOnline } from '@lever/db';
import { apiErrorSchema, recommendationResponseSchema } from '@lever/schemas';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import { createPgvectorSearch } from '../src/candidates.js';
import { createDbUserFeatures, ProductFeatureCache } from '../src/features.js';
import { createMetrics } from '../src/metrics.js';
import { computePopularity } from '../src/popularity.js';
import { PopularityCache } from '../src/popularity-cache.js';
import { createDbPurchases } from '../src/purchases.js';
import { createRecommender } from '../src/recommend.js';
import type { ArtifactStore } from '../src/registry/artifact-store.js';
import { buildCatalog, ModelCatalog } from '../src/registry/model-catalog.js';
import { createModelLoader } from '../src/registry/model-loader.js';
import { createDbModelRegistry } from '../src/registry/model-registry.js';
import { buildRanker, buildUserTower, type FixtureModel } from './fixtures/build-models.js';
import { scoreAndCut } from './flow-fakes.js';
import {
  bearer,
  createApiKey,
  createDbApiKeys,
  seededEnvironment,
  silentLogger,
  useTestDb,
} from './helpers.js';
import {
  associate,
  clearModels,
  deploy,
  RECO_MODEL_EXPERIMENT_ID,
  registerVersion,
} from './registry-helpers.js';

const db = useTestDb();
let environmentId: string;
let projectId: string;
const userId = `user-${randomUUID()}`;

beforeAll(async () => {
  ({ environmentId, projectId } = await seededEnvironment(db, 'development'));
});

afterAll(async () => {
  await db.delete(userFeaturesOnline).where(eq(userFeaturesOnline.userId, userId));
  await db.delete(storeOrders).where(eq(storeOrders.userId, userId));
  await db.delete(productFeaturesOnline);
  await clearModels(db);
});

async function placeOrder(productIds: string[], placedAt: Date): Promise<void> {
  await db.insert(storeOrders).values({
    orderId: `ord-${randomUUID()}`,
    userId,
    items: productIds.map((productId) => ({ productId, quantity: 1, unitPriceCents: 100 })),
    totalCents: 100 * productIds.length,
    customerName: 'Synthetic Customer',
    address: { street: 'Rua Exemplo, 1', city: 'Cidade', state: 'SP' },
    placedAt,
  });
}

describe('online features and purchases in Postgres', () => {
  it('reads the user features, or null for a user without them (AC-5.3)', async () => {
    await db.insert(userFeaturesOnline).values({
      environmentId,
      userId,
      features: { views_14d: 4 },
      featureSchemaVersion: 'fs-1',
      dataThrough: new Date('2026-12-04T00:00:00Z'),
    });
    const lookup = createDbUserFeatures(db);
    expect(await lookup(environmentId, userId)).toEqual({
      features: { views_14d: 4 },
      dataThrough: new Date('2026-12-04T00:00:00Z'),
    });
    expect(await lookup(environmentId, 'nobody')).toBeNull();
  });

  it('003/AC-5.2: reads the products bought since the start of the window', async () => {
    const now = Date.now();
    await placeOrder(['prd-0001', 'prd-0002'], new Date(now - 5 * 86_400_000));
    await placeOrder(['prd-0002', 'prd-0003'], new Date(now - 29 * 86_400_000));
    await placeOrder(['prd-0004'], new Date(now - 31 * 86_400_000));
    const purchases = await createDbPurchases(db)(userId, new Date(now - 30 * 86_400_000));
    expect(purchases).toEqual(new Set(['prd-0001', 'prd-0002', 'prd-0003']));
  });

  it('003/AC-1.4: product features are cached and their age is exposed as a metric', async () => {
    const metrics = createMetrics();
    const now = new Date('2026-12-05T00:00:00Z');
    const cache = new ProductFeatureCache({ db, metrics, now: () => now });
    await db.insert(productFeaturesOnline).values([
      {
        environmentId,
        productId: 'prd-0001',
        features: { price: 1 },
        featureSchemaVersion: 'fs-1',
        dataThrough: new Date('2026-12-04T00:00:00Z'),
      },
      {
        environmentId,
        productId: 'prd-0002',
        features: { price: 2 },
        featureSchemaVersion: 'fs-1',
        dataThrough: new Date('2026-12-04T00:00:00Z'),
      },
    ]);
    await cache.refresh();
    expect(cache.get(environmentId)).toEqual(
      new Map([
        ['prd-0001', { price: 1 }],
        ['prd-0002', { price: 2 }],
      ]),
    );
    expect(cache.get('other').size).toBe(0);
    expect(
      await metrics.registry.getSingleMetricAsString('lever_reco_feature_age_seconds'),
    ).toContain(`{kind="product",environment_id="${environmentId}"} 86400`);

    const before = cache.get(environmentId);
    await cache.refresh();
    expect(cache.get(environmentId)).toBe(before);

    await db
      .update(productFeaturesOnline)
      .set({ features: { price: 9 }, updatedAt: new Date(Date.now() + 1_000) })
      .where(eq(productFeaturesOnline.productId, 'prd-0001'));
    await cache.refresh();
    expect(cache.get(environmentId).get('prd-0001')).toEqual({ price: 9 });
  });

  it('keeps the last popularity list when the computation fails', async () => {
    const error = vi.spyOn(silentLogger, 'error');
    let fail = false;
    const cache = new PopularityCache({
      db,
      logger: silentLogger,
      compute: ({ environmentId: id, limit }) =>
        fail
          ? Promise.reject(new Error('boom'))
          : Promise.resolve([{ productId: 'prd-0001', score: id.length + limit }]),
    });
    expect(cache.get(environmentId, 1)).toEqual([]);
    await cache.refresh();
    expect(cache.get(environmentId, 1)).toEqual([{ productId: 'prd-0001', score: 37 }]);
    fail = true;
    await cache.refresh();
    expect(cache.get(environmentId, 1)).toEqual([{ productId: 'prd-0001', score: 37 }]);
    expect(error).toHaveBeenCalled();

    // With the author's stub still unimplemented, the cache stays empty instead of throwing.
    const stub = new PopularityCache({ db, logger: silentLogger, compute: computePopularity });
    await stub.refresh();
    expect(stub.get(environmentId, 1)).toEqual([]);
  });
});

describe('the service against Postgres', () => {
  let app: FastifyInstance;
  let key: string;
  let liveLabel: string;
  let archivedLabel: string;

  beforeAll(async () => {
    const fixtures = new Map<string, FixtureModel>();
    const publish = async (kind: 'two_tower' | 'ranker', model: FixtureModel) => {
      const version = `v-${randomUUID().slice(0, 8)}`;
      fixtures.set(`s3://lever-models/${kind}/${version}/model.onnx`, model);
      return registerVersion(db, { projectId, kind, version, artifactSha256: model.sha256 });
    };
    const store: ArtifactStore = {
      read(uri) {
        const model = fixtures.get(uri.replace('manifest.json', 'model.onnx'));
        if (model === undefined) return Promise.reject(new Error(`missing ${uri}`));
        return Promise.resolve(
          uri.endsWith('manifest.json') ? Buffer.from(JSON.stringify(model.manifest)) : model.onnx,
        );
      },
    };

    const tower = await publish('two_tower', buildUserTower(1));
    const ranker = await publish('ranker', buildRanker(2));
    const archived = await publish('two_tower', buildUserTower(3));
    await deploy(db, tower, environmentId, 'in_experiment');
    await deploy(db, ranker, environmentId, 'in_experiment');
    await deploy(db, archived, environmentId, 'archived');
    const experimentId = await RECO_MODEL_EXPERIMENT_ID(db);
    await associate(db, experimentId, 'v1', tower, ranker);
    await associate(db, experimentId, 'v2', archived, ranker);
    liveLabel = tower.version;
    archivedLabel = archived.version;

    const snapshot = await createDbModelRegistry(db).snapshot();
    const { catalog, failures } = await buildCatalog(
      snapshot,
      ModelCatalog.empty(),
      createModelLoader(store),
    );
    expect(failures).toEqual([]);

    const metrics = createMetrics();
    const recommend = createRecommender({
      catalog: () => catalog,
      userFeatures: createDbUserFeatures(db),
      productFeatures: () => new Map(),
      candidates: createPgvectorSearch(db, { efSearch: 100 }),
      purchases: createDbPurchases(db),
      rank: scoreAndCut,
      popularity: () => [{ productId: 'prd-0001', score: 1 }],
      metrics,
      logger: silentLogger,
      // Generous: the happy paths must not depend on runner speed (only the timeout test is tight).
      timeoutMs: 30_000,
    });
    ({ key } = await createApiKey(db, environmentId, 'development'));
    app = buildApp({ logger: silentLogger, apiKeys: createDbApiKeys(db), recommend, metrics });
    await app.ready();
  });

  afterAll(() => app.close());

  const post = (body: object) =>
    app.inject({ method: 'POST', url: '/v1/recommendations', headers: bearer(key), payload: body });

  it('003/AC-5.7: an unknown or archived modelVersion answers 404 model_version_not_found', async () => {
    for (const modelVersion of [archivedLabel, 'never-trained']) {
      const response = await post({ userId, slot: 'home', modelVersion });
      expect(response.statusCode).toBe(404);
      expect(apiErrorSchema.parse(response.json()).error.code).toBe('model_version_not_found');
    }
  });

  it('003/AC-5.1: a served modelVersion answers 200 through the whole flow', async () => {
    const response = await post({ userId, slot: 'home', modelVersion: liveLabel, limit: 3 });
    expect(response.statusCode).toBe(200);
    const body = recommendationResponseSchema.parse(response.json());
    // No embeddings were published for this version, so the ranking gets no candidates.
    expect(body).toMatchObject({ modelVersion: liveLabel, fallback: null, items: [] });
  });

  it('003/AC-5.4: no production pair answers popularity with fallback error, never 5xx', async () => {
    const response = await post({ userId, slot: 'home' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ fallback: 'error', modelVersion: 'popularity' });
  });

  it('003/AC-5.3: a user without features gets cold_start', async () => {
    const response = await post({
      userId: 'anonymous-1',
      slot: 'product_page',
      modelVersion: liveLabel,
    });
    expect(response.json()).toMatchObject({
      fallback: 'cold_start',
      items: [{ productId: 'prd-0001', position: 1 }],
    });
  });
});
