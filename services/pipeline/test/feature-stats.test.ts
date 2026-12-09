import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';

import { createFeatureStatMetrics, featureStats } from '../src/feature-stats.js';
import { DATA_THROUGH, DEV_ENV, PROD_ENV } from './feature-fixtures.js';

const row = (environment_id: string, key: string, features: Record<string, number>) => ({
  environment_id,
  key,
  data_through: DATA_THROUGH,
  feature_schema_version: 'fixture-v1',
  features,
});

describe('featureStats (plan-quality D1)', () => {
  it('003/section 11: mean and population stddev of every key, per environment, with no fixed feature names', () => {
    const stats = featureStats([
      row(DEV_ENV, 'u-1', { fixture_a: 1, fixture_b: 10 }),
      row(DEV_ENV, 'u-2', { fixture_a: 3 }),
      row(DEV_ENV, 'u-3', {}),
      row(PROD_ENV, 'u-1', { fixture_a: 5 }),
    ]);
    expect(stats).toEqual([
      { environmentId: DEV_ENV, feature: 'fixture_a', mean: 2, stddev: 1, count: 2 },
      { environmentId: DEV_ENV, feature: 'fixture_b', mean: 10, stddev: 0, count: 1 },
      { environmentId: PROD_ENV, feature: 'fixture_a', mean: 5, stddev: 0, count: 1 },
    ]);
  });

  it('003/section 11: no rows, no statistics', () => {
    expect(featureStats([])).toEqual([]);
  });
});

describe('createFeatureStatMetrics', () => {
  it('003/section 11: publishes lever_reco_online_feature_stat by kind, feature, stat and environment', async () => {
    const registry = new Registry();
    const metrics = createFeatureStatMetrics(registry);
    metrics.record('user', [
      row(DEV_ENV, 'u-1', { fixture_a: 1 }),
      row(DEV_ENV, 'u-2', { fixture_a: 3 }),
    ]);
    const text = await registry.metrics();
    expect(text).toContain(
      `lever_reco_online_feature_stat{kind="user",feature="fixture_a",stat="mean",environment_id="${DEV_ENV}"} 2`,
    );
    expect(text).toContain(
      `lever_reco_online_feature_stat{kind="user",feature="fixture_a",stat="stddev",environment_id="${DEV_ENV}"} 1`,
    );
  });

  it('003/section 11: a new load of one kind replaces its previous statistics and keeps the other kind', async () => {
    const registry = new Registry();
    const metrics = createFeatureStatMetrics(registry);
    metrics.record('user', [row(DEV_ENV, 'u-1', { old_feature: 1 })]);
    metrics.record('product', [row(DEV_ENV, 'prd-0001', { fixture_c: 4 })]);
    metrics.record('user', [row(DEV_ENV, 'u-1', { fixture_a: 2 })]);
    const text = await registry.metrics();
    expect(text).not.toContain('old_feature');
    expect(text).toContain('feature="fixture_a"');
    expect(text).toContain('kind="product",feature="fixture_c"');
  });
});
