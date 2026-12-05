import { RECO_CANDIDATES_K, recommendationResponseSchema } from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { userFeatureRow } from '../src/onnx/session.js';
import { POPULARITY_MODEL_VERSION } from '../src/recommend.js';
import { ModelCatalog, type LoadedPair } from '../src/registry/model-catalog.js';
import { matmul } from './fixtures/build-models.js';
import { buildUserTower } from './fixtures/build-models.js';
import {
  AUTH,
  CANDIDATES,
  ENV,
  fixtureCatalog,
  flowHarness,
  NOW,
  POPULAR,
  product,
} from './flow-fakes.js';
import { captureLogger } from './log-capture.js';

let catalog: ModelCatalog;

beforeAll(async () => {
  catalog = await fixtureCatalog();
});

const request = { userId: 'user-1', slot: 'home' as const, limit: 8 };

async function metricText(harness: ReturnType<typeof flowHarness>, name: string) {
  return harness.metrics.registry.getSingleMetricAsString(name);
}

describe('recommendation flow', () => {
  it('003/AC-5.1: a valid request answers 200 with up to limit ordered items, modelVersion and recommendationId', async () => {
    const harness = flowHarness(catalog);
    const response = recommendationResponseSchema.parse(await harness.recommend(AUTH, request));
    expect(response.fallback).toBeNull();
    expect(response.modelVersion).toBe('v1');
    expect(response.items).toHaveLength(8);
    expect(response.items.map((item) => item.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const scores = response.items.map((item) => item.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const other = await harness.recommend(AUTH, request);
    expect(other.recommendationId).not.toBe(response.recommendationId);
  });

  it('003/AC-5.2: the flow calls features, user tower, pgvector, candidate features and ranker in order with K = 200', async () => {
    const harness = flowHarness(catalog);
    await harness.recommend(AUTH, request);
    expect(harness.calls).toEqual([
      'features',
      'purchases',
      'pgvector',
      'product_features',
      'rank',
    ]);

    // The embedding sent to pgvector is the user tower's output for the user's features.
    const tower = buildUserTower(1);
    const row = userFeatureRow(tower.manifest, { views_14d: 3, purchases_30d: 1 });
    const expected = matmul(row, tower.weights, row.length, 64);
    const [search] = harness.searches;
    expect(search?.versionId).toBe('v1');
    expect(search?.k).toBe(RECO_CANDIDATES_K);
    expect(search?.embedding).toHaveLength(64);
    expected.forEach((value, index) => {
      expect(search?.embedding[index]).toBeCloseTo(value, 4);
    });

    const [input] = harness.rankInputs;
    expect(input?.candidates).toHaveLength(RECO_CANDIDATES_K);
    expect(input?.candidates[0]).toEqual({ ...CANDIDATES[0], features: { price: 10 } });
    expect(input?.candidates[1]?.features).toEqual({});
    expect(input?.limit).toBe(8);
    expect(input?.userFeatures).toEqual({ views_14d: 3, purchases_30d: 1 });

    for (const stage of ['features', 'user_tower', 'pgvector', 'ranker', 'total']) {
      expect(await metricText(harness, 'lever_reco_stage_duration_seconds')).toContain(
        `stage="${stage}"`,
      );
    }
    expect(await metricText(harness, 'lever_reco_scores')).toContain('model_version="v1"');
  });

  it('003/AC-5.2: products purchased in the last 30 days are passed to the ranking', async () => {
    const harness = flowHarness(catalog);
    await harness.recommend(AUTH, request);
    expect(harness.rankInputs[0]?.purchasedProductIds).toEqual(new Set([product(2)]));
    expect(harness.purchaseSince[0]).toEqual(new Date(NOW.getTime() - 30 * 86_400_000));
  });

  it('003/AC-5.3: a user without features gets popularity with fallback cold_start', async () => {
    const harness = flowHarness(catalog, {}, null);
    const response = await harness.recommend(AUTH, { ...request, limit: 5 });
    expect(response.fallback).toBe('cold_start');
    expect(response.modelVersion).toBe('v1');
    expect(response.items).toEqual(
      POPULAR.slice(0, 5).map((item, index) => ({ ...item, position: index + 1 })),
    );
    expect(harness.calls).not.toContain('pgvector');
    expect(await metricText(harness, 'lever_reco_fallbacks_total')).toContain(
      'reason="cold_start",cause="none"} 1',
    );
  });

  describe('003/AC-5.4: a model error, timeout or unloaded model answers 200 with fallback error and logs and counts the reason', () => {
    it('model error', async () => {
      const { logger, lines } = captureLogger();
      const harness = flowHarness(catalog, {
        logger,
        rank: () => Promise.reject(new Error('ranker exploded')),
      });
      const response = await harness.recommend(AUTH, request);
      expect(response.fallback).toBe('error');
      expect(response.items).toHaveLength(8);
      expect(response.items[0]?.productId).toBe(POPULAR[0]?.productId);
      expect(await metricText(harness, 'lever_reco_fallbacks_total')).toContain(
        'reason="error",cause="model_error"} 1',
      );
      const line = lines.find((entry) => entry.cause === 'model_error');
      expect(line).toMatchObject({ environmentId: ENV, modelVersion: 'v1' });
      // No user id in the logs (AGENTS.md).
      expect(JSON.stringify(lines)).not.toContain('user-1');
    });

    it('a popularity list longer than the limit is an error: empty list, not cut', async () => {
      const { logger, lines } = captureLogger();
      const harness = flowHarness(catalog, { logger, popularity: () => POPULAR }, null);
      const response = await harness.recommend(AUTH, request);
      expect(response).toMatchObject({ fallback: 'cold_start', items: [] });
      expect(lines.some((line) => line.limit === 8 && line.items === 30)).toBe(true);
    });

    it('a ranking longer than the limit is a model error', async () => {
      const harness = flowHarness(catalog, {
        rank: (input) =>
          Promise.resolve(input.candidates.map((c) => ({ productId: c.productId, score: 1 }))),
      });
      const response = await harness.recommend(AUTH, request);
      expect(response.fallback).toBe('error');
    });

    it('timeout', async () => {
      const harness = flowHarness(catalog, {
        timeoutMs: 20,
        candidates: () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve([]);
            }, 200);
          }),
      });
      const response = await harness.recommend(AUTH, request);
      expect(response.fallback).toBe('error');
      expect(await metricText(harness, 'lever_reco_fallbacks_total')).toContain(
        'reason="error",cause="timeout"} 1',
      );
    });

    it('model not loaded, or no production pair', async () => {
      const notLoaded = {
        resolve: () => ({ kind: 'not_loaded' as const, label: 'v9' }),
      } as unknown as ModelCatalog;
      const harness = flowHarness(notLoaded);
      const response = await harness.recommend(AUTH, request);
      expect(response).toMatchObject({ fallback: 'error', modelVersion: 'v9' });
      expect(await metricText(harness, 'lever_reco_fallbacks_total')).toContain(
        'reason="error",cause="not_loaded"} 1',
      );

      const empty = flowHarness(ModelCatalog.empty());
      expect(await empty.recommend(AUTH, request)).toMatchObject({
        fallback: 'error',
        modelVersion: POPULARITY_MODEL_VERSION,
      });
    });

    it('a broken user tower is a model error too', async () => {
      const broken = await fixtureCatalog();
      const resolution = broken.resolve(ENV);
      const pair = (resolution as { pair: LoadedPair }).pair;
      vi.spyOn(pair.userTower, 'run').mockRejectedValueOnce(new Error('onnx failed'));
      const harness = flowHarness(broken);
      expect((await harness.recommend(AUTH, request)).fallback).toBe('error');
    });
  });

  it('003/AC-5.7: an unknown or archived modelVersion answers 404 model_version_not_found', async () => {
    const harness = flowHarness(catalog);
    await expect(harness.recommend(AUTH, { ...request, modelVersion: 'v0' })).rejects.toMatchObject(
      {
        code: 'model_version_not_found',
      },
    );
    await expect(
      harness.recommend(AUTH, { ...request, modelVersion: 'v0' }),
    ).rejects.toBeInstanceOf(HttpError);
  });

  it('003/AC-6.2: the modelVersion sent by the client selects the pair of the variant', async () => {
    const harness = flowHarness(catalog);
    const response = await harness.recommend(AUTH, { ...request, modelVersion: 'v2' });
    expect(response.modelVersion).toBe('v2');
    expect(harness.searches[0]?.versionId).toBe('v2');
    const byDefault = await harness.recommend(AUTH, request);
    expect(byDefault.modelVersion).toBe('v1');
  });

  it('003/AC-1.4: feature age is exposed as a metric', async () => {
    const harness = flowHarness(catalog);
    await harness.recommend(AUTH, request);
    expect(await metricText(harness, 'lever_reco_feature_age_seconds')).toContain(
      `lever_reco_feature_age_seconds{kind="user",environment_id="${ENV}"} 3600`,
    );
  });
});
