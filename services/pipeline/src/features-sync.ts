import { productFeaturesOnline, userFeaturesOnline, type Database } from '@lever/db';
import { onlineFeaturesSchema } from '@lever/schemas';
import { sql, type SQL } from 'drizzle-orm';
import pino, { type Logger } from 'pino';
import { z } from 'zod';

import type { FeatureStatMetrics } from './feature-stats.js';
import { StepFailedError, type StepOutcome } from './run.js';
import { queryTrino, type TrinoConfig } from './trino.js';

const defaultLogger = pino({ name: 'pipeline' });

/** Version the feature models emit until the author writes the features (plan-features D3). */
export const UNSET_FEATURE_SCHEMA_VERSION = 'unset';

/** Exit code of a features-sync failure that is not a Trino one (invalid gold rows). */
export const FEATURES_SYNC_FAILED_EXIT_CODE = 1;

export type FeatureKind = 'user' | 'product';

/** One gold row as the online tables store it (spec 003, 7.1 and 7.2). */
export const goldFeatureRowSchema = z.object({
  environment_id: z.uuid(),
  key: z.string().min(1),
  /** Seconds since the epoch, from `to_unixtime(data_through)`. */
  data_through: z.number(),
  feature_schema_version: z.string().min(1),
  /** z.number() rejects NaN and infinities: a non-finite feature fails the step. */
  features: onlineFeaturesSchema,
});
export type GoldFeatureRow = z.infer<typeof goldFeatureRowSchema>;

/** `catalog.schema` of the gold; checked before it is interpolated into SQL. */
export const GOLD_SCHEMA_PATTERN = /^[a-z_]+\.[a-z_]+$/;

const KEY_COLUMN: Record<FeatureKind, string> = { user: 'user_id', product: 'product_id' };

/**
 * The gold rows of the latest data_through of each environment, read as they are (003/AC-1.2):
 * the online load copies the offline table, it never recomputes a feature.
 */
export function latestGoldFeaturesSql(kind: FeatureKind, goldSchema: string): string {
  if (!GOLD_SCHEMA_PATTERN.test(goldSchema)) {
    throw new StepFailedError(
      `features-sync: invalid gold schema ${JSON.stringify(goldSchema)}`,
      FEATURES_SYNC_FAILED_EXIT_CODE,
    );
  }
  const table = `${goldSchema}.${kind}_features`;
  return [
    `SELECT f.environment_id, f.${KEY_COLUMN[kind]} AS key,`,
    '  to_unixtime(f.data_through) AS data_through, f.feature_schema_version, f.features',
    `FROM ${table} AS f`,
    `WHERE f.data_through = (SELECT max(l.data_through) FROM ${table} AS l`,
    '  WHERE l.environment_id = f.environment_id)',
    `ORDER BY f.environment_id, f.${KEY_COLUMN[kind]}`,
  ].join('\n');
}

/** Reads and validates the latest gold rows of one feature table. */
export async function readGoldFeatures(
  trino: TrinoConfig,
  kind: FeatureKind,
  goldSchema = 'lake.gold',
): Promise<GoldFeatureRow[]> {
  const rows = await queryTrino(trino, latestGoldFeaturesSql(kind, goldSchema));
  return rows.map((row, i) => {
    const parsed = goldFeatureRowSchema.safeParse(row);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
      throw new StepFailedError(
        `features-sync: invalid ${kind}_features row ${String(i)} (${paths})`,
        FEATURES_SYNC_FAILED_EXIT_CODE,
      );
    }
    return parsed.data;
  });
}

export interface SyncFeaturesOptions {
  db: Database;
  trino: TrinoConfig;
  /** Rows per INSERT ... ON CONFLICT statement. */
  batchSize: number;
  /** Trino catalog and schema of the gold; `lake.gold` in normal runs. */
  goldSchema?: string;
  logger?: Logger;
  /** Per-feature mean and stddev of the published rows, for the drift panels (plan-quality D1). */
  featureStats?: FeatureStatMetrics;
}

/**
 * Upserts rows of one kind, one transaction per environment, in batches. A row only replaces the
 * online one when its data_through is newer, or equal with different content (plan-features D5):
 * loading twice changes nothing and an older data_through never overwrites a newer one.
 * Users or products missing from the gold are kept, with their older data_through.
 */
export async function upsertOnlineFeatures(
  db: Database,
  kind: FeatureKind,
  rows: readonly GoldFeatureRow[],
  batchSize: number,
): Promise<number> {
  const byEnvironment = new Map<string, GoldFeatureRow[]>();
  for (const row of rows) {
    const list = byEnvironment.get(row.environment_id) ?? [];
    list.push(row);
    byEnvironment.set(row.environment_id, list);
  }

  let written = 0;
  for (const environmentRows of byEnvironment.values()) {
    await db.transaction(async (tx) => {
      for (let start = 0; start < environmentRows.length; start += batchSize) {
        const batch = environmentRows.slice(start, start + batchSize);
        const common = (row: GoldFeatureRow) => ({
          environmentId: row.environment_id,
          features: row.features,
          featureSchemaVersion: row.feature_schema_version,
          dataThrough: new Date(Math.round(row.data_through * 1000)),
        });
        const set = {
          features: sql`excluded.features`,
          featureSchemaVersion: sql`excluded.feature_schema_version`,
          dataThrough: sql`excluded.data_through`,
          updatedAt: sql`now()`,
        };
        if (kind === 'user') {
          const t = userFeaturesOnline;
          const result = await tx
            .insert(t)
            .values(batch.map((row) => ({ ...common(row), userId: row.key })))
            .onConflictDoUpdate({ target: [t.environmentId, t.userId], set, setWhere: newer(t) })
            .returning({ id: t.id });
          written += result.length;
        } else {
          const t = productFeaturesOnline;
          const result = await tx
            .insert(t)
            .values(batch.map((row) => ({ ...common(row), productId: row.key })))
            .onConflictDoUpdate({
              target: [t.environmentId, t.productId],
              set,
              setWhere: newer(t),
            })
            .returning({ id: t.id });
          written += result.length;
        }
      }
    });
  }
  return written;
}

/** ON CONFLICT guard: newer data_through, or the same one with different content. */
function newer(t: typeof userFeaturesOnline | typeof productFeaturesOnline): SQL {
  return sql`excluded.data_through > ${t.dataThrough} or (excluded.data_through = ${t.dataThrough}
    and (excluded.features is distinct from ${t.features}
      or excluded.feature_schema_version is distinct from ${t.featureSchemaVersion}))`;
}

/**
 * The `features-sync` step (spec 003, FR-011, AC-1.4): reads the latest user_features and
 * product_features of the gold through Trino and upserts them into the online tables, keeping
 * the data_through and feature_schema_version of the gold row. Rows with version 'unset' (the
 * author has not written the features yet) are not published; when nothing is left the step is
 * skipped with a warning.
 */
export async function syncOnlineFeatures(options: SyncFeaturesOptions): Promise<StepOutcome> {
  const logger = options.logger ?? defaultLogger;
  const goldSchema = options.goldSchema ?? 'lake.gold';
  const detail: Record<string, number> = {};
  let published = 0;
  for (const kind of ['user', 'product'] as const) {
    const rows = await readGoldFeatures(options.trino, kind, goldSchema);
    const ready = rows.filter((row) => row.feature_schema_version !== UNSET_FEATURE_SCHEMA_VERSION);
    const unset = rows.length - ready.length;
    if (unset > 0) {
      logger.warn(
        { kind, unset },
        `${kind}_features rows with feature_schema_version 'unset' were not published`,
      );
    }
    const written = await upsertOnlineFeatures(options.db, kind, ready, options.batchSize);
    options.featureStats?.record(kind, ready);
    detail[`${kind}Rows`] = ready.length;
    detail[`${kind}Written`] = written;
    detail[`${kind}Unset`] = unset;
    published += ready.length;
  }
  if (published === 0) {
    logger.warn('no published features in the gold (author features not ready?), skipped');
    return { skipped: true, detail };
  }
  return { detail };
}
