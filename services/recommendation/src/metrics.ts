import { createHttpMetrics, type HttpMetrics } from '@lever/service-kit';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';

/** Steps of the recommendation flow timed separately (spec section 11). */
export const RECO_STAGES = ['features', 'user_tower', 'pgvector', 'ranker', 'total'] as const;
export type RecoStage = (typeof RECO_STAGES)[number];

/** Why the model path did not answer (AC-5.4); `cold_start` has no cause. */
export const FALLBACK_CAUSES = ['none', 'timeout', 'model_error', 'not_loaded'] as const;
export type FallbackCause = (typeof FALLBACK_CAUSES)[number];

export interface Metrics extends HttpMetrics {
  stageDuration: Histogram<'stage'>;
  /** Fallback answers by `reason` (`cold_start`, `error`) and `cause`. */
  fallbacks: Counter<'reason' | 'cause'>;
  /** 1 for each model version currently loaded, by `kind` and `version`. */
  loadedModels: Gauge<'kind' | 'version'>;
  /** Failed model loads by `reason` (`integrity`, `download`, `manifest`, `session`). */
  modelLoadErrors: Counter<'reason'>;
  /** Failed registry polls (the previous catalog stays in use). */
  registryErrors: Counter;
  /** Age of the online features, `now - data_through`, by `kind` (`user`, `product`) (AC-1.4). */
  featureAge: Gauge<'kind' | 'environment_id'>;
  /** Scores returned by the ranking, by model version. */
  scores: Histogram<'model_version'>;
}

const PREFIX = 'lever_reco_';

/** Recommendation metrics in a registry of their own (one per app). */
export function createMetrics(): Metrics {
  const registry = new Registry();
  const http = createHttpMetrics(registry, PREFIX);

  return {
    ...http,
    stageDuration: new Histogram({
      name: `${PREFIX}stage_duration_seconds`,
      help: 'Duration of each step of the recommendation flow',
      labelNames: ['stage'] as const,
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.015, 0.025, 0.05, 0.1, 0.25],
      registers: [registry],
    }),
    fallbacks: new Counter({
      name: `${PREFIX}fallbacks_total`,
      help: 'Popularity answers by reason (cold_start, error) and cause',
      labelNames: ['reason', 'cause'] as const,
      registers: [registry],
    }),
    loadedModels: new Gauge({
      name: `${PREFIX}loaded_models`,
      help: 'Model versions currently loaded (1 per kind and version)',
      labelNames: ['kind', 'version'] as const,
      registers: [registry],
    }),
    modelLoadErrors: new Counter({
      name: `${PREFIX}model_load_errors_total`,
      help: 'Model versions that failed to load, by reason',
      labelNames: ['reason'] as const,
      registers: [registry],
    }),
    registryErrors: new Counter({
      name: `${PREFIX}registry_errors_total`,
      help: 'Failed polls of the model registry',
      registers: [registry],
    }),
    featureAge: new Gauge({
      name: `${PREFIX}feature_age_seconds`,
      help: 'Age of the online features (now - data_through), by kind and environment',
      labelNames: ['kind', 'environment_id'] as const,
      registers: [registry],
    }),
    scores: new Histogram({
      name: `${PREFIX}scores`,
      help: 'Scores of the recommended items, by model version',
      labelNames: ['model_version'] as const,
      buckets: [-5, -2, -1, -0.5, 0, 0.25, 0.5, 0.75, 1, 2, 5],
      registers: [registry],
    }),
  };
}
