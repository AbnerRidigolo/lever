import { dbEnvSchema } from '@lever/db';
import { parseEnv } from '@lever/schemas';
import { z } from 'zod';

import { DEFAULT_LAG_MS } from './audit-extract.js';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

export const pipelineEnvSchema = z.object({
  DATABASE_URL: dbEnvSchema.shape.DATABASE_URL,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Lake object storage (SeaweedFS locally); defaults match infra/docker-compose.yml. */
  LAKE_S3_ENDPOINT: z.url().default('http://127.0.0.1:8333'),
  LAKE_S3_ACCESS_KEY: z.string().min(1).default('lever-local-access-key'),
  LAKE_S3_SECRET_KEY: z.string().min(1).default('lever-local-secret-key'),
  LAKE_S3_REGION: z.string().min(1).default('us-east-1'),
  LAKE_BUCKET: z.string().min(1).default('lever-lake'),
  /** Maximum audit_log rows copied into one bronze file per run. */
  PIPELINE_AUDIT_BATCH_SIZE: positiveInt(5000),
  /** Upper bound for one request to the lake; a hung connection is abandoned. */
  PIPELINE_S3_TIMEOUT_MS: positiveInt(10_000),
  /** audit_log rows newer than `now - lag` wait for a later run (see `extractAuditLog`). */
  PIPELINE_AUDIT_LAG_MS: z.coerce.number().int().nonnegative().default(DEFAULT_LAG_MS),
  /** Maximum orders written to one silver-landing file per batch. */
  PIPELINE_ORDERS_BATCH_SIZE: positiveInt(500),
  /** Upper bound on batches per step and run, so a backlog that never drains cannot loop forever. */
  PIPELINE_MAX_BATCHES: positiveInt(100),
  /** Trino HTTP API, read by the features-sync step (spec 003, plan-features D4). */
  TRINO_URL: z.url().default('http://127.0.0.1:8080'),
  TRINO_USER: z.string().min(1).default('lever-pipeline'),
  /** Rows per upsert batch of the online feature tables (plan-features D5). */
  FEATURES_SYNC_BATCH_SIZE: positiveInt(1000),
  /**
   * Prometheus Pushgateway that receives the online feature statistics after a run (plan-quality
   * D1). The pipeline is a batch job Prometheus cannot scrape; unset, nothing is pushed.
   */
  PIPELINE_PUSHGATEWAY_URL: z.url().optional(),
});
export type PipelineEnv = z.infer<typeof pipelineEnvSchema>;

export function loadPipelineEnv(
  source: Record<string, string | undefined> = process.env,
): PipelineEnv {
  return parseEnv(pipelineEnvSchema, source);
}
