import { dbEnvSchema } from '@lever/db';
import { parseEnv } from '@lever/schemas';
import { z } from 'zod';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

export const recommendationEnvSchema = z.object({
  DATABASE_URL: dbEnvSchema.shape.DATABASE_URL,
  RECOMMENDATION_HOST: z.string().min(1).default('0.0.0.0'),
  RECOMMENDATION_PORT: z.coerce.number().int().min(1).max(65_535).default(4300),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** How long a validated API key is trusted before it is checked again. */
  API_KEY_CACHE_TTL_MS: positiveInt(30_000),
  /** Object storage of the model registry (SeaweedFS locally); defaults match infra/docker-compose.yml. */
  LAKE_S3_ENDPOINT: z.url().default('http://localhost:8333'),
  LAKE_S3_ACCESS_KEY: z.string().min(1).default('lever-local-access-key'),
  LAKE_S3_SECRET_KEY: z.string().min(1).default('lever-local-secret-key'),
  LAKE_S3_REGION: z.string().min(1).default('us-east-1'),
  /** Bucket of the immutable ONNX artifacts (FR-004); created at startup when missing (plan D9). */
  LEVER_MODELS_BUCKET: z.string().min(1).default('lever-models'),
  /** Server-side budget for the model path; past it the request gets popularity (plan D8). */
  RECO_MODEL_TIMEOUT_MS: positiveInt(100),
  /** How often the registry is polled for changes (plan D3). */
  RECO_REGISTRY_POLL_MS: positiveInt(5_000),
  /** How often the popularity lists are recomputed. */
  RECO_POPULARITY_REFRESH_MS: positiveInt(60_000),
  /** `hnsw.ef_search` for the candidate query (plan D6). */
  RECO_HNSW_EF_SEARCH: z.coerce.number().int().min(1).max(1_000).default(100),
  /** How long a replaced model stays loaded so in-flight requests can finish (AC-5.6). */
  RECO_MODEL_RELEASE_GRACE_MS: positiveInt(30_000),
  /** Traces are exported only when this is set. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  OTEL_SERVICE_NAME: z.string().min(1).default('lever-recommendation'),
});
export type RecommendationEnv = z.infer<typeof recommendationEnvSchema>;

export function loadRecommendationEnv(
  source: Record<string, string | undefined> = process.env,
): RecommendationEnv {
  return parseEnv(recommendationEnvSchema, source);
}
