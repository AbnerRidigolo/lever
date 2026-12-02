import { dbEnvSchema } from '@lever/db';
import { parseEnv } from '@lever/schemas';
import { z } from 'zod';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

export const pipelineEnvSchema = z.object({
  DATABASE_URL: dbEnvSchema.shape.DATABASE_URL,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Lake object storage (SeaweedFS locally); defaults match infra/docker-compose.yml. */
  LAKE_S3_ENDPOINT: z.url().default('http://localhost:8333'),
  LAKE_S3_ACCESS_KEY: z.string().min(1).default('lever-local-access-key'),
  LAKE_S3_SECRET_KEY: z.string().min(1).default('lever-local-secret-key'),
  LAKE_S3_REGION: z.string().min(1).default('us-east-1'),
  LAKE_BUCKET: z.string().min(1).default('lever-lake'),
  /** Maximum audit_log rows copied into one bronze file per run. */
  PIPELINE_AUDIT_BATCH_SIZE: positiveInt(5000),
  /** Upper bound for one request to the lake; a hung connection is abandoned. */
  PIPELINE_S3_TIMEOUT_MS: positiveInt(10_000),
});
export type PipelineEnv = z.infer<typeof pipelineEnvSchema>;

export function loadPipelineEnv(
  source: Record<string, string | undefined> = process.env,
): PipelineEnv {
  return parseEnv(pipelineEnvSchema, source);
}
