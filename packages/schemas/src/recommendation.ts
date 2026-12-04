import { z } from 'zod';

import { resourceKeySchema, uuidSchema } from './common.js';
import { productIdSchema } from './products.js';

/** Candidates retrieved from pgvector and passed to the ranker (section 8.3, Q9). */
export const RECO_CANDIDATES_K = 200;
/** Dimension of the two-tower embeddings, `vector(64)` (Q5). */
export const EMBEDDING_DIMENSIONS = 64;
export const RECO_LIMIT_DEFAULT = 8;
export const RECO_LIMIT_MAX = 20;
/** Products bought in the last N days are excluded from the list (section 8.3). */
export const PURCHASE_EXCLUSION_DAYS = 30;

export const RECO_SLOTS = ['home', 'product_page'] as const;
export const recoSlotSchema = z.enum(RECO_SLOTS);
export type RecoSlot = z.infer<typeof recoSlotSchema>;

export const RECO_FALLBACKS = ['cold_start', 'error'] as const;
export const recoFallbackSchema = z.enum(RECO_FALLBACKS);
export type RecoFallback = z.infer<typeof recoFallbackSchema>;

export const modelVersionLabelSchema = z.string().min(1).max(64);

/** Body of `POST /v1/recommendations` (section 10). */
export const recommendationRequestSchema = z.object({
  userId: z.string().min(1).max(256),
  slot: recoSlotSchema,
  limit: z.int().min(1).max(RECO_LIMIT_MAX).default(RECO_LIMIT_DEFAULT),
  modelVersion: modelVersionLabelSchema.optional(),
  contextProductId: productIdSchema.optional(),
});
export type RecommendationRequest = z.infer<typeof recommendationRequestSchema>;

export const recommendationItemSchema = z.object({
  productId: productIdSchema,
  score: z.number(),
  position: z.int().min(1),
});
export type RecommendationItem = z.infer<typeof recommendationItemSchema>;

export const recommendationResponseSchema = z.object({
  recommendationId: uuidSchema,
  modelVersion: modelVersionLabelSchema,
  fallback: recoFallbackSchema.nullable(),
  items: z.array(recommendationItemSchema).max(RECO_LIMIT_MAX),
});
export type RecommendationResponse = z.infer<typeof recommendationResponseSchema>;

/** Track events sent by the store for the showcase (section 10). */
export const RECO_EVENT_NAMES = ['reco_impression', 'reco_click'] as const;
export type RecoEventName = (typeof RECO_EVENT_NAMES)[number];

/** Properties of `reco_impression` and `reco_click`; a subset of `eventPropertiesSchema`. */
export const recoEventPropertiesSchema = z.object({
  recommendationId: uuidSchema,
  productId: productIdSchema,
  position: z.int().min(1),
  slot: recoSlotSchema,
  modelVersion: modelVersionLabelSchema,
});
export type RecoEventProperties = z.infer<typeof recoEventPropertiesSchema>;

export const MODEL_KINDS = ['two_tower', 'ranker'] as const;
export const modelKindSchema = z.enum(MODEL_KINDS);
export type ModelKind = z.infer<typeof modelKindSchema>;

export const MODEL_STATUSES = ['candidate', 'in_experiment', 'production', 'archived'] as const;
export const modelStatusSchema = z.enum(MODEL_STATUSES);
export type ModelStatus = z.infer<typeof modelStatusSchema>;

/**
 * Allowed status transitions (section 8.4). Archiving a `production` version is only valid
 * when another `production` exists; that check depends on state and stays with the caller.
 */
export const MODEL_STATUS_TRANSITIONS = {
  candidate: ['in_experiment', 'archived'],
  in_experiment: ['production', 'candidate'],
  production: ['archived'],
  archived: [],
} as const satisfies Record<ModelStatus, readonly ModelStatus[]>;

export function canTransitionModelStatus(from: ModelStatus, to: ModelStatus): boolean {
  const targets: readonly ModelStatus[] = MODEL_STATUS_TRANSITIONS[from];
  return targets.includes(to);
}

export const offlineMetricsSchema = z.record(z.string().min(1), z.number());
export type OfflineMetrics = z.infer<typeof offlineMetricsSchema>;

/** Model registry entry (section 10, AC-3.1). */
export const modelVersionSchema = z.object({
  kind: modelKindSchema,
  version: modelVersionLabelSchema,
  artifactUri: z.string().min(1).max(1024),
  artifactSha256: z.string().regex(/^[a-f0-9]{64}$/, 'must be a lowercase sha256 hex digest'),
  featureSchemaVersion: z.string().min(1).max(64),
  offlineMetrics: offlineMetricsSchema,
  dataThrough: z.iso.datetime({ offset: true }),
  /** Status in one environment; stored per environment in `model_deployments`. */
  status: modelStatusSchema,
});
export type ModelVersion = z.infer<typeof modelVersionSchema>;

/** Experiment variant → model versions (section 10, FR-007). */
export const variantModelSchema = z.object({
  experimentKey: resourceKeySchema,
  variantKey: resourceKeySchema,
  twoTowerVersion: modelVersionLabelSchema,
  rankerVersion: modelVersionLabelSchema,
});
export type VariantModel = z.infer<typeof variantModelSchema>;

/** Online features: generic map of finite numbers; the names are the author's (plan-base D7). */
export const onlineFeaturesSchema = z.record(z.string().min(1), z.number());
export type OnlineFeatures = z.infer<typeof onlineFeaturesSchema>;
