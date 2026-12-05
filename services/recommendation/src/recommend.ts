import { randomUUID } from 'node:crypto';

import {
  PURCHASE_EXCLUSION_DAYS,
  RECO_CANDIDATES_K,
  type OnlineFeatures,
  type RecoFallback,
  type RecommendationRequest,
  type RecommendationResponse,
} from '@lever/schemas';
import { HttpError, withTimeout, type AuthenticatedKey } from '@lever/service-kit';
import type { FastifyBaseLogger } from 'fastify';

import type { CandidateSearch } from './candidates.js';
import type { UserFeatureLookup } from './features.js';
import type { FallbackCause, Metrics, RecoStage } from './metrics.js';
import { userFeatureRow } from './onnx/session.js';
import type { PurchaseLookup } from './purchases.js';
import type { RankFn, RankedList } from './ranking.js';
import type { LoadedPair, ModelCatalog } from './registry/model-catalog.js';

/** `modelVersion` of an answer that had no model pair to name (no `production` pair). */
export const POPULARITY_MODEL_VERSION = 'popularity';

const DAY_MS = 86_400_000;

export interface RecommendDeps {
  catalog: () => ModelCatalog;
  userFeatures: UserFeatureLookup;
  productFeatures: (environmentId: string) => ReadonlyMap<string, OnlineFeatures>;
  candidates: CandidateSearch;
  purchases: PurchaseLookup;
  rank: RankFn;
  popularity: (environmentId: string, limit: number) => RankedList;
  metrics: Pick<Metrics, 'stageDuration' | 'fallbacks' | 'featureAge' | 'scores'>;
  logger: FastifyBaseLogger;
  /** Budget of the model path (plan D8). */
  timeoutMs: number;
  now?: () => Date;
}

/** The model path ended without a ranked list: answer with popularity. */
class ColdStart {
  readonly kind = 'cold_start';
}

/** Times one step; the duration is recorded whether it succeeds or not. */
async function timed<T>(
  metrics: RecommendDeps['metrics'],
  stage: RecoStage,
  action: () => Promise<T>,
): Promise<T> {
  const end = metrics.stageDuration.startTimer({ stage });
  try {
    return await action();
  } finally {
    end();
  }
}

/**
 * The recommendation flow (AC-5.2): online user features → user tower → pgvector (K = 200) →
 * candidate features → the author's ranking. Any error or timeout answers popularity with
 * `fallback: 'error'` (AC-5.4); a user without features gets `cold_start` (AC-5.3). Only an
 * unknown or archived `modelVersion` is an error for the client (404, AC-5.7).
 */
export function createRecommender(deps: RecommendDeps) {
  const now = deps.now ?? (() => new Date());

  async function runModel(
    environmentId: string,
    request: RecommendationRequest,
    pair: LoadedPair,
  ): Promise<RankedList | ColdStart> {
    const since = new Date(now().getTime() - PURCHASE_EXCLUSION_DAYS * DAY_MS);
    const [user, purchased] = await timed(deps.metrics, 'features', () =>
      Promise.all([
        deps.userFeatures(environmentId, request.userId),
        deps.purchases(request.userId, since),
      ]),
    );
    if (user === null) return new ColdStart();
    deps.metrics.featureAge.set(
      { kind: 'user', environment_id: environmentId },
      (now().getTime() - user.dataThrough.getTime()) / 1000,
    );

    const embedding = await timed(deps.metrics, 'user_tower', () =>
      pair.userTower.run([userFeatureRow(pair.userTower.manifest, user.features)]),
    );
    const nearest = await timed(deps.metrics, 'pgvector', () =>
      deps.candidates(pair.twoTower.id, embedding, RECO_CANDIDATES_K),
    );
    const productFeatures = deps.productFeatures(environmentId);
    const candidates = nearest.map((candidate) => ({
      ...candidate,
      features: productFeatures.get(candidate.productId) ?? {},
    }));

    const ranked = await timed(deps.metrics, 'ranker', () =>
      deps.rank({
        userFeatures: user.features,
        candidates,
        purchasedProductIds: purchased,
        limit: request.limit,
        scoreBatch: (rows) => pair.rankerModel.run(rows),
      }),
    );
    if (ranked.length > request.limit) {
      throw new Error(`ranking returned ${ranked.length} items for a limit of ${request.limit}`);
    }
    return ranked;
  }

  function respond(
    list: RankedList,
    modelVersion: string,
    fallback: RecoFallback | null,
  ): RecommendationResponse {
    return {
      recommendationId: randomUUID(),
      modelVersion,
      fallback,
      items: list.map((item, index) => ({
        productId: item.productId,
        score: item.score,
        position: index + 1,
      })),
    };
  }

  function fallback(
    environmentId: string,
    request: RecommendationRequest,
    modelVersion: string,
    reason: RecoFallback,
    cause: FallbackCause,
  ): RecommendationResponse {
    deps.metrics.fallbacks.inc({ reason, cause });
    // The list, its order and its cut are the author's (popularity.ts); one longer than the limit
    // is an error, answered with an empty list rather than cut here.
    const list = deps.popularity(environmentId, request.limit);
    if (list.length > request.limit) {
      deps.logger.error(
        { environmentId, items: list.length, limit: request.limit },
        'popularity returned more items than the limit, answering an empty list',
      );
      return respond([], modelVersion, reason);
    }
    return respond(list, modelVersion, reason);
  }

  return async function recommend(
    auth: AuthenticatedKey,
    request: RecommendationRequest,
  ): Promise<RecommendationResponse> {
    const { environmentId } = auth;
    const end = deps.metrics.stageDuration.startTimer({ stage: 'total' });
    try {
      const resolution = deps.catalog().resolve(environmentId, request.modelVersion);
      if (resolution.kind === 'unknown') {
        throw new HttpError(
          'model_version_not_found',
          `Model version ${request.modelVersion ?? ''} is not served in this environment`,
        );
      }
      if (resolution.kind === 'not_loaded') {
        const modelVersion = resolution.label ?? POPULARITY_MODEL_VERSION;
        deps.logger.warn(
          { environmentId, modelVersion, cause: 'not_loaded' },
          'recommendation model not loaded, answering popularity',
        );
        return fallback(environmentId, request, modelVersion, 'error', 'not_loaded');
      }

      const { pair } = resolution;
      try {
        const result = await withTimeout(
          runModel(environmentId, request, pair),
          deps.timeoutMs,
          'recommendation model',
        );
        if (result instanceof ColdStart) {
          return fallback(environmentId, request, pair.label, 'cold_start', 'none');
        }
        for (const item of result)
          deps.metrics.scores.observe({ model_version: pair.label }, item.score);
        return respond(result, pair.label, null);
      } catch (error) {
        const cause: FallbackCause =
          error instanceof Error && error.message.endsWith(`timed out after ${deps.timeoutMs} ms`)
            ? 'timeout'
            : 'model_error';
        // The user id stays out of the logs (AGENTS.md).
        deps.logger.error(
          { err: error, environmentId, modelVersion: pair.label, cause },
          'recommendation model failed, answering popularity',
        );
        return fallback(environmentId, request, pair.label, 'error', cause);
      }
    } finally {
      end();
    }
  };
}
