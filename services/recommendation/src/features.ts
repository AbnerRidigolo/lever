import { productFeaturesOnline, userFeaturesOnline, type Database } from '@lever/db';
import { onlineFeaturesSchema, type OnlineFeatures } from '@lever/schemas';
import { and, count, eq, max } from 'drizzle-orm';

import type { Metrics } from './metrics.js';

export interface UserFeatureRow {
  features: OnlineFeatures;
  dataThrough: Date;
}

/** Online features of one user, or null when the user has none (cold start, AC-5.3). */
export type UserFeatureLookup = (
  environmentId: string,
  userId: string,
) => Promise<UserFeatureRow | null>;

export function createDbUserFeatures(db: Database): UserFeatureLookup {
  return async (environmentId, userId) => {
    const [row] = await db
      .select({
        features: userFeaturesOnline.features,
        dataThrough: userFeaturesOnline.dataThrough,
      })
      .from(userFeaturesOnline)
      .where(
        and(
          eq(userFeaturesOnline.environmentId, environmentId),
          eq(userFeaturesOnline.userId, userId),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    return { features: onlineFeaturesSchema.parse(row.features), dataThrough: row.dataThrough };
  };
}

export interface ProductFeatureCacheOptions {
  db: Database;
  metrics: Pick<Metrics, 'featureAge'>;
  now?: () => Date;
}

interface EnvironmentFeatures {
  fingerprint: string;
  features: ReadonlyMap<string, OnlineFeatures>;
  dataThrough: Date;
}

const EMPTY: ReadonlyMap<string, OnlineFeatures> = new Map();

/**
 * Online product features of every environment, in memory (plan D10, ~2,000 rows each). `refresh`
 * reloads an environment only when its row count or last update changed.
 */
export class ProductFeatureCache {
  private environments = new Map<string, EnvironmentFeatures>();
  private readonly now: () => Date;

  constructor(private readonly options: ProductFeatureCacheOptions) {
    this.now = options.now ?? (() => new Date());
  }

  get(environmentId: string): ReadonlyMap<string, OnlineFeatures> {
    return this.environments.get(environmentId)?.features ?? EMPTY;
  }

  async refresh(): Promise<void> {
    const { db } = this.options;
    const summaries = await db
      .select({
        environmentId: productFeaturesOnline.environmentId,
        rows: count(),
        updatedAt: max(productFeaturesOnline.updatedAt),
        dataThrough: max(productFeaturesOnline.dataThrough),
      })
      .from(productFeaturesOnline)
      .groupBy(productFeaturesOnline.environmentId);

    const next = new Map<string, EnvironmentFeatures>();
    for (const summary of summaries) {
      const fingerprint = `${summary.rows}:${summary.updatedAt?.toISOString() ?? ''}`;
      const current = this.environments.get(summary.environmentId);
      if (current?.fingerprint === fingerprint) {
        next.set(summary.environmentId, current);
        continue;
      }
      const rows = await db
        .select({
          productId: productFeaturesOnline.productId,
          features: productFeaturesOnline.features,
        })
        .from(productFeaturesOnline)
        .where(eq(productFeaturesOnline.environmentId, summary.environmentId));
      next.set(summary.environmentId, {
        fingerprint,
        features: new Map(
          rows.map((row) => [row.productId, onlineFeaturesSchema.parse(row.features)]),
        ),
        dataThrough: summary.dataThrough ?? new Date(0),
      });
    }
    this.environments = next;
    this.observeAge();
  }

  /** `now - data_through` of the newest product features of each environment (AC-1.4). */
  observeAge(): void {
    const now = this.now().getTime();
    for (const [environmentId, { dataThrough }] of this.environments) {
      this.options.metrics.featureAge.set(
        { kind: 'product', environment_id: environmentId },
        (now - dataThrough.getTime()) / 1000,
      );
    }
  }
}
