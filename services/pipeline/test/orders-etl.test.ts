import { gunzipSync } from 'node:zlib';

import { DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { createDb, storeOrders, type DbConnection, type Database } from '@lever/db';
import { cleanOrderSchema } from '@lever/schemas';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { handleOrdersBatch } from '../src/orders-etl.js';
import { readObjects, startSeaweedfs, type TestSeaweedfs } from './seaweedfs.js';

const PREFIX = 'silver-landing/orders/';
const NAME = 'Maria Aparecida Teste';
const STREET = 'Rua das Acacias Imaginarias, 4321';

let connection: DbConnection;
let lake: TestSeaweedfs;
const now = new Date('2026-12-02T10:00:00.000Z');

beforeAll(async () => {
  connection = createDb(inject('databaseUrl'), { maxConnections: 2 });
  lake = await startSeaweedfs();
});

afterAll(async () => {
  await lake.close();
  await connection.close();
});

beforeEach(async () => {
  await connection.db.delete(storeOrders);
  const objects = await readObjects(lake.client, lake.bucket);
  if (objects.length > 0) {
    await lake.client.send(
      new DeleteObjectsCommand({
        Bucket: lake.bucket,
        Delete: { Objects: objects.map((o) => ({ Key: o.key })) },
      }),
    );
  }
});

async function insertOrder(
  orderId: string,
  state: string | null = 'SP',
  placedAt = new Date('2026-12-01T12:00:00Z'),
): Promise<void> {
  await connection.db.insert(storeOrders).values({
    orderId,
    userId: 'user-1',
    items: [{ productId: 'p-1', quantity: 2, unitPriceCents: 1500 }],
    totalCents: 3000,
    customerName: NAME,
    address: { street: STREET, city: 'Sao Paulo', ...(state === null ? {} : { state }) },
    placedAt,
  });
}

async function statusOf(orderId: string): Promise<string | undefined> {
  const [row] = await connection.db
    .select({ status: storeOrders.status })
    .from(storeOrders)
    .where(eq(storeOrders.orderId, orderId));
  return row?.status;
}

function run(overrides: { db?: Database; logger?: pino.Logger; limit?: number } = {}) {
  return handleOrdersBatch({
    db: overrides.db ?? connection.db,
    s3: lake.client,
    bucket: lake.bucket,
    now: () => now,
    limit: overrides.limit ?? 100,
    ...(overrides.logger === undefined ? {} : { logger: overrides.logger }),
  });
}

function ordersIn(body: Buffer): Record<string, unknown>[] {
  return gunzipSync(body)
    .toString('utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe('handleOrdersBatch', () => {
  it('002/AC-3.4: cleaned orders keep only the state and never the name or street', async () => {
    await insertOrder('ord-clean-1');
    await insertOrder('ord-clean-2');

    const result = await run();
    expect(result.loaded).toBe(2);
    expect(result.key).toMatch(
      /^silver-landing\/orders\/.+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.ndjson\.gz$/,
    );

    // Every object in the bucket, not only the orders prefix.
    const all = await readObjects(lake.client, lake.bucket);
    expect(all.length).toBeGreaterThan(0);
    for (const object of all) {
      const text = object.key.endsWith('.gz')
        ? gunzipSync(object.body).toString('utf8')
        : object.body.toString('utf8');
      expect(text).not.toContain(NAME);
      expect(text).not.toContain(STREET);
      expect(text).not.toContain('Acacias');
      expect(text).not.toContain('Maria');
    }

    const written = (await readObjects(lake.client, lake.bucket, PREFIX)).flatMap((o) =>
      ordersIn(o.body),
    );
    expect(written.map((o) => o.orderId).sort()).toEqual(['ord-clean-1', 'ord-clean-2']);
    for (const order of written) {
      expect(cleanOrderSchema.safeParse(order).success).toBe(true);
      expect(order.state).toBe('SP');
    }
    expect(await statusOf('ord-clean-1')).toBe('loaded');
  });

  it('002/AC-3.4: an order already loaded is not loaded again', async () => {
    await insertOrder('ord-once-1');
    expect((await run()).loaded).toBe(1);
    const before = await readObjects(lake.client, lake.bucket, PREFIX);
    const result = await run();
    expect(result).toEqual({ loaded: 0, key: null });
    const after = await readObjects(lake.client, lake.bucket, PREFIX);
    expect(after.map((o) => o.key)).toEqual(before.map((o) => o.key));
  });

  it('if marking as loaded fails, the next run writes the order again (deduplicated in the silver)', async () => {
    await insertOrder('ord-retry-1');
    const failing = new Proxy(connection.db, {
      get(target, prop, receiver): unknown {
        if (prop === 'update') {
          return () => {
            throw new Error('mark failed');
          };
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    await expect(run({ db: failing })).rejects.toThrow('mark failed');
    expect(await statusOf('ord-retry-1')).toBe('pending_etl');

    const before = (await readObjects(lake.client, lake.bucket, PREFIX)).length;
    const retry = await run();
    expect(retry.loaded).toBe(1);
    expect(await statusOf('ord-retry-1')).toBe('loaded');

    const objects = await readObjects(lake.client, lake.bucket, PREFIX);
    expect(objects).toHaveLength(before + 1);
    const copies = objects
      .flatMap((o) => ordersIn(o.body))
      .filter((o) => o.orderId === 'ord-retry-1');
    expect(copies).toHaveLength(2);
  });

  it('invalid orders stay pending and are logged without personal data', async () => {
    await insertOrder('ord-bad-1', null);
    await insertOrder('ord-good-1');
    const chunks: string[] = [];
    const logger = pino(
      { level: 'info' },
      {
        write: (line: string) => {
          chunks.push(line);
        },
      },
    );

    const result = await run({ logger });
    expect(result.loaded).toBe(1);
    expect(await statusOf('ord-bad-1')).toBe('pending_etl');
    expect(await statusOf('ord-good-1')).toBe('loaded');

    const logged = chunks.join('');
    expect(logged).toContain('ord-bad-1');
    expect(logged).toContain('customer.address.state');
    expect(logged).not.toContain(NAME);
    expect(logged).not.toContain(STREET);
    expect(logged).not.toContain('Sao Paulo');

    // The bad order is skipped again on every run, never written.
    const again = await run({ logger });
    expect(again).toEqual({ loaded: 0, key: null });
    expect(await statusOf('ord-bad-1')).toBe('pending_etl');
  });

  it('respects the limit and drains the backlog over successive runs', async () => {
    await insertOrder('ord-lim-1', 'SP', new Date('2026-12-01T10:00:00Z'));
    await insertOrder('ord-lim-2', 'SP', new Date('2026-12-01T11:00:00Z'));
    expect((await run({ limit: 1 })).loaded).toBe(1);
    expect(await statusOf('ord-lim-1')).toBe('loaded');
    expect(await statusOf('ord-lim-2')).toBe('pending_etl');
    expect((await run({ limit: 5 })).loaded).toBe(1);
    expect(await statusOf('ord-lim-2')).toBe('loaded');
  });

  it('invalid orders ahead in the queue do not starve valid ones (limit 1)', async () => {
    await insertOrder('ord-early-bad', null, new Date('2026-12-01T08:00:00Z'));
    await insertOrder('ord-late-good', 'RJ', new Date('2026-12-01T09:00:00Z'));

    const result = await run({ limit: 1, logger: pino({ level: 'silent' }) });
    expect(result.loaded).toBe(1);
    expect(await statusOf('ord-late-good')).toBe('loaded');
    expect(await statusOf('ord-early-bad')).toBe('pending_etl');
  });

  it('when nothing is valid, no object is written', async () => {
    await insertOrder('ord-only-bad', null);
    const result = await run({ logger: pino({ level: 'silent' }) });
    expect(result).toEqual({ loaded: 0, key: null });
    expect(await readObjects(lake.client, lake.bucket)).toHaveLength(0);
    expect(await statusOf('ord-only-bad')).toBe('pending_etl');
  });
});
