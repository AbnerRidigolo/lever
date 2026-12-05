import { createDb, productFeaturesOnline, userFeaturesOnline, type DbConnection } from '@lever/db';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { compareFeatureSamples, type FeatureSample } from '../src/features-parity.js';
import { syncOnlineFeatures } from '../src/features-sync.js';
import { closeFakeTrino, fakeTrino } from './fake-trino.js';
import { goldPages, productRows, userRows, type GoldValues } from './feature-fixtures.js';

let connection: DbConnection;

beforeAll(() => {
  connection = createDb(inject('databaseUrl'), { maxConnections: 2 });
});

afterAll(async () => {
  await connection.close();
});

beforeEach(async () => {
  await connection.db.delete(userFeaturesOnline);
  await connection.db.delete(productFeaturesOnline);
  const trino = await fakeTrino(goldPages(userRows(), productRows()));
  await syncOnlineFeatures({
    db: connection.db,
    trino: { url: trino.url, user: 'lever-pipeline' },
    batchSize: 2,
    logger: pino({ level: 'silent' }),
  });
});

afterEach(closeFakeTrino);

const offline = (rows: GoldValues[]): FeatureSample[] =>
  rows.map(([environmentId, key, dataThrough, featureSchemaVersion, features]) => ({
    environmentId,
    key,
    dataThrough: new Date(dataThrough * 1000),
    featureSchemaVersion,
    features: features as Record<string, number>,
  }));

async function onlineUsers(): Promise<FeatureSample[]> {
  return (await connection.db.select().from(userFeaturesOnline)).map((r) => ({
    ...r,
    key: r.userId,
  }));
}

async function onlineProducts(): Promise<FeatureSample[]> {
  return (await connection.db.select().from(productFeaturesOnline)).map((r) => ({
    ...r,
    key: r.productId,
  }));
}

describe('compareFeatureSamples', () => {
  it('003/AC-1.3: for the same user and data_through online and offline features are identical', async () => {
    const result = compareFeatureSamples(offline(userRows()), await onlineUsers());
    expect(result).toEqual({ compared: 4, mismatches: [] });
  });

  it('003/AC-1.3: the same holds for a sample of products', async () => {
    const result = compareFeatureSamples(offline(productRows()), await onlineProducts());
    expect(result).toEqual({ compared: 3, mismatches: [] });
  });

  it('003/AC-1.3: a single differing value fails the parity check', async () => {
    const online = await onlineUsers();
    const tampered = online.map((row) =>
      row.key === 'u-002' && row.environmentId === online[0]?.environmentId
        ? { ...row, features: { ...row.features, fixture_b: 2e-9 } }
        : row,
    );
    const result = compareFeatureSamples(offline(userRows()), tampered);
    expect(result.mismatches).toEqual([
      expect.objectContaining({ key: 'u-002', reason: 'features', names: ['fixture_b'] }),
    ]);
  });

  it('003/AC-1.3: a missing row, another data_through or another version also fail', () => {
    const [first] = offline(userRows());
    if (first === undefined) throw new Error('fixture without rows');
    const reasons = (online: FeatureSample[]) =>
      compareFeatureSamples([first], online).mismatches.map((m) => m.reason);
    expect(reasons([])).toEqual(['missing_online']);
    expect(reasons([{ ...first, dataThrough: new Date(0) }])).toEqual(['data_through']);
    expect(reasons([{ ...first, featureSchemaVersion: 'x' }])).toEqual(['feature_schema_version']);
    expect(reasons([{ ...first, features: { ...first.features, extra: 1 } }])).toEqual([
      'features',
    ]);
  });
});
