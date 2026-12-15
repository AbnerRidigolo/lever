import { createDb, productFeaturesOnline, userFeaturesOnline, type DbConnection } from '@lever/db';
import { asc } from 'drizzle-orm';
import pino from 'pino';
import { Registry } from 'prom-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { createFeatureStatMetrics } from '../src/feature-stats.js';
import { latestGoldFeaturesSql, syncOnlineFeatures } from '../src/features-sync.js';
import { StepFailedError } from '../src/run.js';
import { closeFakeTrino, fakeTrino } from './fake-trino.js';
import {
  DATA_THROUGH,
  DEV_ENV,
  goldPages,
  productRows,
  userRows,
  type GoldValues,
} from './feature-fixtures.js';

let connection: DbConnection;
const logger = pino({ level: 'silent' });

beforeAll(() => {
  connection = createDb(inject('databaseUrl'), { maxConnections: 2 });
});

afterAll(async () => {
  await connection.close();
});

beforeEach(async () => {
  await connection.db.delete(userFeaturesOnline);
  await connection.db.delete(productFeaturesOnline);
});

afterEach(closeFakeTrino);

async function sync(users: GoldValues[], products: GoldValues[], batchSize = 2) {
  const trino = await fakeTrino(goldPages(users, products));
  const outcome = await syncOnlineFeatures({
    db: connection.db,
    trino: { url: trino.url, user: 'lever-pipeline' },
    batchSize,
    logger,
  });
  return { outcome, seen: trino.seen };
}

async function onlineUsers() {
  return connection.db
    .select()
    .from(userFeaturesOnline)
    .orderBy(asc(userFeaturesOnline.environmentId), asc(userFeaturesOnline.userId));
}

async function onlineProducts() {
  return connection.db
    .select()
    .from(productFeaturesOnline)
    .orderBy(asc(productFeaturesOnline.environmentId), asc(productFeaturesOnline.productId));
}

describe('syncOnlineFeatures', () => {
  it('003/AC-1.4: loading twice leaves the online tables unchanged', async () => {
    const first = await sync(userRows(), productRows());
    expect(first.outcome.detail).toMatchObject({ userWritten: 4, productWritten: 3 });
    const users = await onlineUsers();
    const products = await onlineProducts();

    const second = await sync(userRows(), productRows());

    expect(second.outcome.detail).toMatchObject({ userWritten: 0, productWritten: 0 });
    expect(await onlineUsers()).toEqual(users);
    expect(await onlineProducts()).toEqual(products);
  });

  it('003/AC-1.4: each online row keeps the data_through and feature_schema_version it came from', async () => {
    await sync(userRows(), productRows());
    for (const row of [...(await onlineUsers()), ...(await onlineProducts())]) {
      expect(row.dataThrough).toEqual(new Date('2026-02-03T00:00:00Z'));
      expect(row.featureSchemaVersion).toBe('fixture-v1');
    }
  });

  it('003/AC-1.4: an older data_through never overwrites a newer one', async () => {
    await sync(userRows(), productRows());
    const before = await onlineUsers();
    const older = userRows(DATA_THROUGH - 86_400, 'fixture-v0').map(
      ([env, key, dt, version]): GoldValues => [env, key, dt, version, { fixture_a: 99 }],
    );

    const outcome = await sync(older, []);

    expect(outcome.outcome.detail).toMatchObject({ userWritten: 0 });
    expect(await onlineUsers()).toEqual(before);

    const newer = userRows(DATA_THROUGH + 86_400, 'fixture-v2');
    await sync(newer, []);
    const after = await onlineUsers();
    expect(after.map((r) => r.featureSchemaVersion)).toEqual(Array(4).fill('fixture-v2'));
    expect(after[0]?.dataThrough).toEqual(new Date('2026-02-04T00:00:00Z'));
  });

  it('003/AC-1.2: the online load reads the same gold rows as the offline table, without recomputing', async () => {
    const { seen } = await sync(userRows(), productRows());

    expect(seen.map((s) => s.body)).toEqual([
      latestGoldFeaturesSql('user', 'lake.gold'),
      latestGoldFeaturesSql('product', 'lake.gold'),
    ]);
    expect(seen[0]?.body).toContain('FROM lake.gold.user_features AS f');
    expect(seen[0]?.body).toContain('max(l.data_through)');
    const users = await onlineUsers();
    expect(users.map((r) => [r.environmentId, r.userId, r.features])).toEqual(
      userRows().map(([env, key, , , features]) => [env, key, features]),
    );
  });

  it('003/section 11 (plan-quality D1): after the load, the metrics have the mean and stddev of the published rows', async () => {
    const trino = await fakeTrino(goldPages(userRows(), productRows()));
    const registry = new Registry();
    await syncOnlineFeatures({
      db: connection.db,
      trino: { url: trino.url, user: 'lever-pipeline' },
      batchSize: 2,
      logger,
      featureStats: createFeatureStatMetrics(registry),
    });
    const text = await registry.metrics();
    const stat = (kind: string, feature: string, name: string, env: string) => {
      const match = new RegExp(
        `lever_reco_online_feature_stat\\{kind="${kind}",feature="${feature}",stat="${name}",environment_id="${env}"\\} (\\S+)`,
      ).exec(text);
      return Number(match?.[1]);
    };
    // fixture_a in DEV_ENV: 1.5 and -2.25; fixture_c: 0.333333333333 and 12.
    expect(stat('user', 'fixture_a', 'mean', DEV_ENV)).toBeCloseTo(-0.375, 9);
    expect(stat('user', 'fixture_a', 'stddev', DEV_ENV)).toBeCloseTo(1.875, 9);
    expect(stat('product', 'fixture_c', 'mean', DEV_ENV)).toBeCloseTo(6.1666666666665, 9);
    expect(stat('product', 'fixture_c', 'stddev', DEV_ENV)).toBeCloseTo(5.8333333333335, 9);
  });

  it('features with unset schema version are not published', async () => {
    const lines: { msg: string }[] = [];
    const capture = pino({}, { write: (chunk: string) => lines.push(JSON.parse(chunk) as never) });
    const trino = await fakeTrino(
      goldPages(userRows(DATA_THROUGH, 'unset'), productRows(DATA_THROUGH, 'unset')),
    );

    const outcome = await syncOnlineFeatures({
      db: connection.db,
      trino: { url: trino.url, user: 'lever-pipeline' },
      batchSize: 10,
      logger: capture,
    });

    expect(outcome.skipped).toBe(true);
    expect(outcome.detail).toMatchObject({ userUnset: 4, productUnset: 3 });
    expect(await onlineUsers()).toEqual([]);
    expect(await onlineProducts()).toEqual([]);
    expect(lines.some((l) => l.msg.includes("'unset'"))).toBe(true);
  });

  it('rejects a gold schema that is not catalog.schema before building the SQL', () => {
    expect(latestGoldFeaturesSql('user', 'lake.gold_golden')).toContain(
      'lake.gold_golden.user_features',
    );
    for (const bad of ['lake', 'lake.gold; DROP TABLE x', 'Lake.Gold', 'lake.gold.extra']) {
      expect(() => latestGoldFeaturesSql('user', bad)).toThrow(StepFailedError);
    }
  });

  it('a non-finite feature value fails the step', async () => {
    const bad: GoldValues[] = [
      [DEV_ENV, 'u-001', DATA_THROUGH, 'fixture-v1', { fixture_a: 'NaN' }],
    ];
    await expect(sync(bad, [])).rejects.toBeInstanceOf(StepFailedError);
    await expect(sync(bad, [])).rejects.toThrow('invalid user_features row 0 (features.fixture_a)');
    expect(await onlineUsers()).toEqual([]);
  });
});
