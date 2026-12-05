import { createDb } from '@lever/db';
import { ApiKeyStore, createDbApiKeySource, createLogger, withTimeout } from '@lever/service-kit';

import { buildApp } from './app.js';
import { createPgvectorSearch } from './candidates.js';
import { loadRecommendationEnv } from './env.js';
import { createDbUserFeatures, ProductFeatureCache } from './features.js';
import { createMetrics } from './metrics.js';
import { computePopularity } from './popularity.js';
import { PopularityCache } from './popularity-cache.js';
import { createDbPurchases } from './purchases.js';
import { rankCandidates } from './ranking.js';
import { createRecommender } from './recommend.js';
import { createS3ArtifactStore, createS3Client, ensureBucket } from './registry/artifact-store.js';
import { buildCatalog, CatalogHolder, reportLoadFailures } from './registry/model-catalog.js';
import { createModelLoader } from './registry/model-loader.js';
import { createDbModelRegistry } from './registry/model-registry.js';

const env = loadRecommendationEnv();
const logger = createLogger('lever-recommendation', env.LOG_LEVEL);
const database = createDb(env.DATABASE_URL);
const metrics = createMetrics();

const apiKeys = new ApiKeyStore({
  source: createDbApiKeySource(database.db),
  logger,
  ttlMs: env.API_KEY_CACHE_TTL_MS,
});

const s3 = createS3Client({
  endpoint: env.LAKE_S3_ENDPOINT,
  region: env.LAKE_S3_REGION,
  accessKeyId: env.LAKE_S3_ACCESS_KEY,
  secretAccessKey: env.LAKE_S3_SECRET_KEY,
});
const holder = new CatalogHolder({
  metrics,
  logger,
  releaseGraceMs: env.RECO_MODEL_RELEASE_GRACE_MS,
});
const productFeatures = new ProductFeatureCache({ db: database.db, metrics });
const popularity = new PopularityCache({
  db: database.db,
  compute: computePopularity,
  logger,
});

const recommend = createRecommender({
  catalog: () => holder.current(),
  userFeatures: createDbUserFeatures(database.db),
  productFeatures: (environmentId) => productFeatures.get(environmentId),
  candidates: createPgvectorSearch(database.db, { efSearch: env.RECO_HNSW_EF_SEARCH }),
  purchases: createDbPurchases(database.db),
  rank: rankCandidates,
  popularity: (environmentId) => popularity.get(environmentId),
  metrics,
  logger,
  timeoutMs: env.RECO_MODEL_TIMEOUT_MS,
});

const app = buildApp({ logger, apiKeys, metrics, recommend });

/** Loads the `production` and `in_experiment` versions before serving (AC-5.6). */
async function loadModels(): Promise<void> {
  await ensureBucket(s3, env.LEVER_MODELS_BUCKET);
  const snapshot = await createDbModelRegistry(database.db).snapshot();
  const loader = createModelLoader(createS3ArtifactStore(s3));
  const { catalog, failures } = await buildCatalog(snapshot, holder.current(), loader);
  reportLoadFailures(failures, metrics, logger);
  holder.swap(catalog);
  await Promise.all([productFeatures.refresh(), popularity.refresh()]);
}

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
    await holder.close();
    s3.destroy();
    await withTimeout(database.close(), 5_000, 'closing the database pool');
  } catch (error) {
    logger.error({ err: error }, 'error during shutdown');
    process.exitCode = 1;
  }
}

process.once('SIGINT', (signal) => void shutdown(signal));
process.once('SIGTERM', (signal) => void shutdown(signal));

try {
  await loadModels();
  await app.listen({ host: env.RECOMMENDATION_HOST, port: env.RECOMMENDATION_PORT });
} catch (error) {
  logger.fatal({ err: error }, 'failed to start');
  process.exitCode = 1;
  await shutdown('startup-failure');
}
