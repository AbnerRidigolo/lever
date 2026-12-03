import { S3Client } from '@aws-sdk/client-s3';

import type { PipelineEnv } from './env.js';

/**
 * S3 client for the lake: path-style addressing (SeaweedFS has no bucket subdomains) and one
 * bounded attempt, so a half-open connection fails instead of hanging the pipeline run.
 */
export function createLakeClient(
  env: Pick<
    PipelineEnv,
    | 'LAKE_S3_ENDPOINT'
    | 'LAKE_S3_REGION'
    | 'LAKE_S3_ACCESS_KEY'
    | 'LAKE_S3_SECRET_KEY'
    | 'PIPELINE_S3_TIMEOUT_MS'
  >,
): S3Client {
  return new S3Client({
    endpoint: env.LAKE_S3_ENDPOINT,
    region: env.LAKE_S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: env.LAKE_S3_ACCESS_KEY, secretAccessKey: env.LAKE_S3_SECRET_KEY },
    maxAttempts: 1,
    requestHandler: {
      connectionTimeout: env.PIPELINE_S3_TIMEOUT_MS,
      requestTimeout: env.PIPELINE_S3_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
}
