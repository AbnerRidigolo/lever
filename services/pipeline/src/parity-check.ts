/**
 * Online x offline feature parity against the local stack (spec 003, AC-1.3; plan-features D8b),
 * run by data/dbt/scripts/test-reco-gold.sh: loads the gold of PARITY_GOLD_SCHEMA into the
 * database of DATABASE_URL with the features-sync step, then compares the first PARITY_SAMPLE
 * users and products (ORDER BY key, deterministic) of the offline table with the online rows.
 * Exits 1 on any difference.
 */
import { createDb, productFeaturesOnline, userFeaturesOnline } from '@lever/db';
import { parseEnv } from '@lever/schemas';
import pino from 'pino';
import { z } from 'zod';

import { pipelineEnvSchema } from './env.js';
import { compareFeatureSamples, type FeatureSample } from './features-parity.js';
import {
  UNSET_FEATURE_SCHEMA_VERSION,
  readGoldFeatures,
  syncOnlineFeatures,
  type FeatureKind,
} from './features-sync.js';

const env = parseEnv(
  pipelineEnvSchema.extend({
    PARITY_GOLD_SCHEMA: z
      .string()
      .regex(/^[a-z_]+\.[a-z_]+$/)
      .default('lake.gold'),
    PARITY_SAMPLE: z.coerce.number().int().positive().default(50),
  }),
  process.env,
);
const logger = pino({ name: 'parity-check', level: env.LOG_LEVEL });
const trino = { url: env.TRINO_URL, user: env.TRINO_USER };
const { db, close } = createDb(env.DATABASE_URL);

let failed = false;
try {
  await syncOnlineFeatures({
    db,
    trino,
    batchSize: env.FEATURES_SYNC_BATCH_SIZE,
    goldSchema: env.PARITY_GOLD_SCHEMA,
    logger,
  });
  for (const kind of ['user', 'product'] as const satisfies FeatureKind[]) {
    const offline: FeatureSample[] = (await readGoldFeatures(trino, kind, env.PARITY_GOLD_SCHEMA))
      .filter((row) => row.feature_schema_version !== UNSET_FEATURE_SCHEMA_VERSION)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, env.PARITY_SAMPLE)
      .map((row) => ({
        environmentId: row.environment_id,
        key: row.key,
        dataThrough: new Date(Math.round(row.data_through * 1000)),
        featureSchemaVersion: row.feature_schema_version,
        features: row.features,
      }));
    const online: FeatureSample[] =
      kind === 'user'
        ? (await db.select().from(userFeaturesOnline)).map((r) => ({ ...r, key: r.userId }))
        : (await db.select().from(productFeaturesOnline)).map((r) => ({ ...r, key: r.productId }));
    const result = compareFeatureSamples(offline, online);
    if (result.compared === 0 || result.mismatches.length > 0) failed = true;
    logger.info({ kind, ...result }, `${kind} feature parity`);
  }
} finally {
  await close();
}
process.exitCode = failed ? 1 : 0;
