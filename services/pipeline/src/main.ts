/**
 * `pipeline:run` (D9): audit_log extraction, orders ETL, load_bronze, build_silver, dbt build, the
 * online feature load (spec 003, FR-011) and, once `services/analysis` exists, the analysis.
 * Exits with the code of the first failed step.
 */
import { fileURLToPath } from 'node:url';

import { createDb } from '@lever/db';
import pino from 'pino';
import { Pushgateway, Registry } from 'prom-client';

import { extractAuditLog } from './audit-extract.js';
import { loadPipelineEnv } from './env.js';
import { createFeatureStatMetrics } from './feature-stats.js';
import { syncOnlineFeatures } from './features-sync.js';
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
const registry = new Registry();
const featureStats = createFeatureStatMetrics(registry);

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
      'features-sync': () =>
        syncOnlineFeatures({
          db,
          trino: { url: env.TRINO_URL, user: env.TRINO_USER },
          batchSize: env.FEATURES_SYNC_BATCH_SIZE,
          logger,
          featureStats,
        }),
      analysis: () => {
        // FR-012: the analysis job belongs to services/analysis (another worktree); this step is
        // a stub until it is wired, whether or not that package exists.
        logger.warn('analysis step is not wired to services/analysis yet, skipped');
        return Promise.resolve({ skipped: true });
      },
    },
  });
  exitCode = result.exitCode;
  if (env.PIPELINE_PUSHGATEWAY_URL !== undefined) {
    try {
      await new Pushgateway(env.PIPELINE_PUSHGATEWAY_URL, {}, registry).push({
        jobName: 'pipeline',
      });
    } catch (error) {
      // The statistics feed a dashboard only: a failed push is reported, the run result stands.
      logger.error({ err: error }, 'could not push the online feature statistics');
    }
  }
} finally {
  await close();
  s3.destroy();
}
process.exitCode = exitCode;
