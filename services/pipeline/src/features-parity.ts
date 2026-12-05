import type { OnlineFeatures } from '@lever/schemas';

/** One side of the parity check: a feature row keyed by environment and user or product. */
export interface FeatureSample {
  environmentId: string;
  key: string;
  dataThrough: Date;
  featureSchemaVersion: string;
  features: OnlineFeatures;
}

export interface FeatureMismatch {
  environmentId: string;
  key: string;
  reason: 'missing_online' | 'data_through' | 'feature_schema_version' | 'features';
  /** Feature names whose values differ (only for `features`). */
  names?: string[];
}

export interface ParityResult {
  compared: number;
  mismatches: FeatureMismatch[];
}

const sampleKey = (s: Pick<FeatureSample, 'environmentId' | 'key'>) =>
  `${s.environmentId}\u0000${s.key}`;

/**
 * Parity of online and offline features (003/AC-1.3), with zero tolerance: for every offline
 * row of the sample, the online row of the same environment and key must exist, with the same
 * data_through, feature_schema_version and exactly the same feature names and values.
 */
export function compareFeatureSamples(
  offline: readonly FeatureSample[],
  online: readonly FeatureSample[],
): ParityResult {
  const byKey = new Map(online.map((row) => [sampleKey(row), row]));
  const mismatches: FeatureMismatch[] = [];
  for (const expected of offline) {
    const id = { environmentId: expected.environmentId, key: expected.key };
    const actual = byKey.get(sampleKey(expected));
    if (actual === undefined) {
      mismatches.push({ ...id, reason: 'missing_online' });
    } else if (actual.dataThrough.getTime() !== expected.dataThrough.getTime()) {
      mismatches.push({ ...id, reason: 'data_through' });
    } else if (actual.featureSchemaVersion !== expected.featureSchemaVersion) {
      mismatches.push({ ...id, reason: 'feature_schema_version' });
    } else {
      const names = [
        ...new Set([...Object.keys(expected.features), ...Object.keys(actual.features)]),
      ].filter((name) => !Object.is(expected.features[name], actual.features[name]));
      if (names.length > 0) mismatches.push({ ...id, reason: 'features', names: names.sort() });
    }
  }
  return { compared: offline.length, mismatches };
}
