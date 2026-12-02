/**
 * `pipeline:run` (D9): audit_log extraction, orders ETL, load_bronze, build_silver, dbt build and,
 * once `services/analysis` exists, the analysis. Exits with the code of the first failed step.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createDb } from '@lever/db';
import pino from 'pino';

import { extractAuditLog } from './audit-extract.js';
import { loadPipelineEnv } from './env.js';
import { handleOrdersBatch } from './orders-etl.js';
import { dbtBuildArgs, dockerStep, drain, runPipeline, sparkJobArgs } from './run.js';
import { createLakeClient } from './s3.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const env = loadPipelineEnv();
const logger = pino({ name: 'pipeline', level: env.LOG_LEVEL });
const { db, close } = createDb(env.DATABASE_URL);
const s3 = createLakeClient(env);
const now = () => new Date();
const bucket = env.LAKE_BUCKET;

const drained = (result: Awaited<ReturnType<typeof drain>>, what: string) => {
  if (result.bounded) {
    logger.warn(
      { batches: result.batches },
      `${what}: batch bound reached, the rest waits for the next run`,
    );
  }
  return { detail: { batches: result.batches, items: result.items, bounded: result.bounded } };
};

let exitCode: number;
try {
  const result = await runPipeline({
    logger,
    steps: {
      'audit-extract': async () =>
        drained(
          await drain(
            async () =>
              (
                await extractAuditLog({
                  db,
                  s3,
                  bucket,
                  now,
                  lagMs: env.PIPELINE_AUDIT_LAG_MS,
                  batchSize: env.PIPELINE_AUDIT_BATCH_SIZE,
                  logger,
                })
              ).rows,
            env.PIPELINE_AUDIT_BATCH_SIZE,
            env.PIPELINE_MAX_BATCHES,
          ),
          'audit log extraction',
        ),
      'orders-etl': async () =>
        drained(
          await drain(
            async () =>
              (
                await handleOrdersBatch({
                  db,
                  s3,
                  bucket,
                  now,
                  limit: env.PIPELINE_ORDERS_BATCH_SIZE,
                  logger,
                })
              ).loaded,
            env.PIPELINE_ORDERS_BATCH_SIZE,
            env.PIPELINE_MAX_BATCHES,
          ),
          'orders ETL',
        ),
      'load-bronze': dockerStep(sparkJobArgs('load_bronze'), REPO_ROOT),
      'build-silver': dockerStep(sparkJobArgs('build_silver'), REPO_ROOT),
      'dbt-build': dockerStep(dbtBuildArgs(), REPO_ROOT),
      analysis: () => {
        // FR-012: the analysis job belongs to services/analysis, which does not exist yet.
        const present = existsSync(`${REPO_ROOT}services/analysis/package.json`);
        logger.info({ present }, 'analysis step not wired yet, skipped');
        return Promise.resolve({ skipped: true });
      },
    },
  });
  exitCode = result.exitCode;
} finally {
  await close();
  s3.destroy();
}
process.exitCode = exitCode;
