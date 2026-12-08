import type { OnlineFeatures } from '@lever/schemas';
import type { AuthenticatedKey } from '@lever/service-kit';

import type { Candidate } from '../src/candidates.js';
import { createMetrics, type Metrics } from '../src/metrics.js';
import { loadOnnxModel, type OnnxModel } from '../src/onnx/session.js';
import type { RankFn, RankInput, RankedList } from '../src/ranking.js';
import { createRecommender, type RecommendDeps } from '../src/recommend.js';
import { buildCatalog, ModelCatalog } from '../src/registry/model-catalog.js';
import type { RegistryVersion } from '../src/registry/model-loader.js';
import type { RegistrySnapshot } from '../src/registry/model-registry.js';
import { buildRanker, buildUserTower } from './fixtures/build-models.js';
import { silentLogger } from './helpers.js';

export const ENV = '11111111-1111-4111-8111-111111111111';
export const AUTH: AuthenticatedKey = { apiKeyId: 'key', environmentId: ENV, projectId: 'project' };
export const NOW = new Date('2026-12-05T12:00:00Z');

const version = (id: string, kind: 'two_tower' | 'ranker'): RegistryVersion => ({
  id,
  kind,
  version: id,
  artifactUri: `s3://lever-models/${id}/model.onnx`,
  artifactSha256: 'a'.repeat(64),
});

/** Catalog with pairs `v1` (production) and `v2` (in experiment), real ONNX fixture models. */
export async function fixtureCatalog(): Promise<ModelCatalog> {
  const models = new Map<string, Promise<OnnxModel>>([
    ['v1', loadOnnxModel(buildUserTower(1).onnx, buildUserTower(1).manifest)],
    ['r1', loadOnnxModel(buildRanker(2).onnx, buildRanker(2).manifest)],
    ['v2', loadOnnxModel(buildUserTower(3).onnx, buildUserTower(3).manifest)],
    ['r2', loadOnnxModel(buildRanker(4).onnx, buildRanker(4).manifest)],
  ]);
  const pair = (t: string, r: string) => ({
    label: t,
    twoTower: version(t, 'two_tower'),
    ranker: version(r, 'ranker'),
  });
  const snapshot: RegistrySnapshot = {
    environments: [
      {
        environmentId: ENV,
        defaultPair: pair('v1', 'r1'),
        pairs: [pair('v1', 'r1'), pair('v2', 'r2')],
      },
    ],
  };
  const { catalog } = await buildCatalog(snapshot, ModelCatalog.empty(), (v) => {
    const model = models.get(v.id);
    if (model === undefined) throw new Error(`no fixture for ${v.id}`);
    return model;
  });
  return catalog;
}

export const product = (index: number): string => `prd-${String(index).padStart(4, '0')}`;

/** 250 candidates; the search returns at most k. */
export const CANDIDATES: Candidate[] = Array.from({ length: 250 }, (_, index) => ({
  productId: product(index + 1),
  distance: index / 1000,
}));

export const POPULAR: RankedList = Array.from({ length: 30 }, (_, index) => ({
  productId: product(9000 + index),
  score: 30 - index,
}));

export interface FlowHarness {
  deps: RecommendDeps;
  metrics: Metrics;
  calls: string[];
  rankInputs: RankInput[];
  searches: { versionId: string; embedding: Float32Array; k: number }[];
  purchaseSince: Date[];
  recommend: ReturnType<typeof createRecommender>;
}

/** Rank double: scores every candidate with the ONNX ranker and keeps the best `limit`. */
export const scoreAndCut: RankFn = async (input) => {
  const rows = input.candidates.map((candidate) =>
    Float32Array.from([candidate.distance, candidate.features.price ?? 0, 0]),
  );
  const scores = await input.scoreBatch(rows);
  return input.candidates
    .map((candidate, index) => ({ productId: candidate.productId, score: scores[index] ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit);
};

export function flowHarness(
  catalog: ModelCatalog,
  overrides: Partial<RecommendDeps> = {},
  userFeatures: OnlineFeatures | null = { views_14d: 3, purchases_30d: 1 },
): FlowHarness {
  const metrics = createMetrics();
  const calls: string[] = [];
  const rankInputs: RankInput[] = [];
  const searches: FlowHarness['searches'] = [];
  const purchaseSince: Date[] = [];
  const rank = overrides.rank ?? scoreAndCut;
  const deps: RecommendDeps = {
    catalog: () => catalog,
    userFeatures: () => {
      calls.push('features');
      return Promise.resolve(
        userFeatures === null
          ? null
          : { features: userFeatures, dataThrough: new Date(NOW.getTime() - 3_600_000) },
      );
    },
    purchases: (_userId, since) => {
      calls.push('purchases');
      purchaseSince.push(since);
      return Promise.resolve(new Set([product(2)]));
    },
    candidates: (versionId, embedding, k) => {
      calls.push('pgvector');
      searches.push({ versionId, embedding, k });
      return Promise.resolve(CANDIDATES.slice(0, k));
    },
    productFeatures: () => {
      calls.push('product_features');
      return new Map([[product(1), { price: 10 }]]);
    },
    rank: (input) => {
      calls.push('rank');
      rankInputs.push(input);
      return rank(input);
    },
    popularity: (_environmentId, limit) => POPULAR.slice(0, limit),
    metrics,
    logger: silentLogger,
    // Generous on purpose: only the timeout test sets a short budget. A tight default made the happy
    // paths depend on runner speed (first ONNX run, cold start, CPU contention).
    timeoutMs: 30_000,
    now: () => NOW,
    ...overrides,
  };
  if (overrides.rank !== undefined) {
    deps.rank = (input) => {
      calls.push('rank');
      rankInputs.push(input);
      return rank(input);
    };
  }
  return {
    deps,
    metrics,
    calls,
    rankInputs,
    searches,
    purchaseSince,
    recommend: createRecommender(deps),
  };
}
