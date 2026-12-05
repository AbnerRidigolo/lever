import { parseEnv } from '@lever/schemas';
import { z } from 'zod';

/** Same pattern as the SDK: `lvr_dev_...` or `lvr_prd_...` (plan-traffic, D7). */
const API_KEY_PATTERN = /^lvr_(?:dev|prd)_[A-Za-z0-9_-]+$/;
const httpUrl = z.url({ protocol: /^https?$/ });

export const trafficEnvSchema = z.object({
  LEVER_API_KEY: z
    .string()
    .regex(API_KEY_PATTERN, 'must be a Lever API key (lvr_dev_... or lvr_prd_...)'),
  LEVER_DECISION_URL: httpUrl.default('http://localhost:4000'),
  LEVER_COLLECTOR_URL: httpUrl.default('http://localhost:4100'),
  /** Only the `store` mode needs it (plan-traffic, D1). */
  LEVER_STORE_URL: httpUrl.optional(),
  /** `POST /v1/recommendations`; only the reco-model experiment phase calls it (003, D8). */
  LEVER_RECOMMENDATION_URL: httpUrl.default('http://localhost:4300'),
  /** The catalog source of the reco-model scenario (003, D1); other scenarios ignore it. */
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** `/metrics` while the run lasts; 0 picks a free port. */
  TRAFFIC_METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(4200),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  OTEL_SERVICE_NAME: z.string().min(1).default('lever-traffic'),
});
export type TrafficEnv = z.infer<typeof trafficEnvSchema>;

export function loadTrafficEnv(
  source: Record<string, string | undefined> = process.env,
): TrafficEnv {
  return parseEnv(trafficEnvSchema, source);
}
