import { Gauge, type Registry } from 'prom-client';

import type { FeatureKind, GoldFeatureRow } from './features-sync.js';

/** Mean and population standard deviation of one feature key in one environment. */
export interface FeatureStat {
  environmentId: string;
  feature: string;
  mean: number;
  stddev: number;
  /** Rows that have the key. */
  count: number;
}

/**
 * Per-feature statistics of the rows published by the online load (plan-quality D1). The keys
 * come from the rows themselves: which features exist is the author's decision (spec 003, 8.1),
 * so no name is fixed here. Sorted by environment and feature.
 */
export function featureStats(
  rows: readonly Pick<GoldFeatureRow, 'environment_id' | 'features'>[],
): FeatureStat[] {
  // Welford's online algorithm: numerically stable for large and small values alike.
  const acc = new Map<
    string,
    { environmentId: string; feature: string; n: number; mean: number; m2: number }
  >();
  for (const row of rows) {
    for (const [feature, value] of Object.entries(row.features)) {
      const id = `${row.environment_id}\u0000${feature}`;
      const entry = acc.get(id) ?? {
        environmentId: row.environment_id,
        feature,
        n: 0,
        mean: 0,
        m2: 0,
      };
      entry.n += 1;
      const delta = value - entry.mean;
      entry.mean += delta / entry.n;
      entry.m2 += delta * (value - entry.mean);
      acc.set(id, entry);
    }
  }
  return [...acc.values()]
    .sort((a, b) =>
      a.environmentId === b.environmentId
        ? a.feature.localeCompare(b.feature)
        : a.environmentId.localeCompare(b.environmentId),
    )
    .map(({ environmentId, feature, n, mean, m2 }) => ({
      environmentId,
      feature,
      mean,
      stddev: Math.sqrt(m2 / n),
      count: n,
    }));
}

const STATS = ['mean', 'stddev'] as const;

export interface FeatureStatMetrics {
  /** Replaces the statistics of one kind with those of the rows just published. */
  record(
    kind: FeatureKind,
    rows: readonly Pick<GoldFeatureRow, 'environment_id' | 'features'>[],
  ): void;
}

/**
 * `lever_reco_online_feature_stat{kind, feature, stat="mean"|"stddev", environment_id}`, read by
 * the drift panels of "Lever / Recomendação" (spec 003 section 11).
 */
export function createFeatureStatMetrics(registry: Registry): FeatureStatMetrics {
  const gauge = new Gauge({
    name: 'lever_reco_online_feature_stat',
    help: 'Mean and population stddev of each online feature in the last features-sync load',
    labelNames: ['kind', 'feature', 'stat', 'environment_id'] as const,
    registers: [registry],
  });
  const published = new Map<FeatureKind, { feature: string; environment_id: string }[]>();
  return {
    record(kind, rows) {
      for (const labels of published.get(kind) ?? []) {
        for (const stat of STATS)
          gauge.remove({
            kind,
            feature: labels.feature,
            stat,
            environment_id: labels.environment_id,
          });
      }
      const stats = featureStats(rows);
      for (const stat of stats) {
        const { feature, environmentId: environment_id } = stat;
        gauge.set({ kind, feature, stat: 'mean', environment_id }, stat.mean);
        gauge.set({ kind, feature, stat: 'stddev', environment_id }, stat.stddev);
      }
      published.set(
        kind,
        stats.map((stat) => ({ feature: stat.feature, environment_id: stat.environmentId })),
      );
    },
  };
}
