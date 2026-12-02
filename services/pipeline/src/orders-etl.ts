import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { storeOrders, type Database } from '@lever/db';
import { cleanOrderSchema, etlOrderSchema, type CleanOrder } from '@lever/schemas';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import pino, { type Logger } from 'pino';

const gzipAsync = promisify(gzip);
const defaultLogger = pino({ name: 'pipeline' });

export const ORDERS_PREFIX = 'silver-landing/orders/';

export interface HandleOrdersBatchOptions {
  db: Database;
  s3: S3Client;
  bucket: string;
  /** Clock; injectable for tests. */
  now: () => Date;
  /** Maximum orders read from `store_orders` in one run. */
  limit: number;
  /** Receives run summaries and per-order rejections (order id and reason codes only). */
  logger?: Logger;
}

export interface HandleOrdersBatchResult {
  loaded: number;
  /** Key of the file written, or `null` when no order was written. */
  key: string | null;
}

/**
 * Orders ETL (FR-005, D4): reads `pending_etl` orders, reduces each to a `cleanOrderSchema` record
 * (no name, address cut down to the state: 002/AC-3.4), writes ONE gzip NDJSON file under
 * `silver-landing/orders/<timestamp>-<uuid>.ndjson.gz`, and only then marks the written orders
 * `loaded` in a single UPDATE. If that UPDATE fails the orders stay `pending_etl` and the next
 * run writes them again; the silver deduplicates by `orderId`.
 *
 * An order that fails validation is left `pending_etl` and logged with its id and the failing
 * paths and issue codes only. It never blocks the rest of the batch.
 */
export async function handleOrdersBatch(
  options: HandleOrdersBatchOptions,
): Promise<HandleOrdersBatchResult> {
  const { db, s3, bucket, limit } = options;
  const logger = options.logger ?? defaultLogger;

  // Keyset pagination on (placed_at, id): the cursor moves past every order read in this run
  // (valid ones are still pending until the final UPDATE; rejected ones stay pending for good), so
  // `limit` invalid orders at the head of the queue cannot starve the valid ones behind them, and
  // the query keeps a fixed parameter count. The cursor keeps placed_at as Postgres text to
  // preserve microseconds, which a JS Date would truncate.
  const clean: CleanOrder[] = [];
  let cursor: { placedAt: string; id: string } | null = null;
  let read = 0;
  while (clean.length < limit) {
    const rows = await db
      .select({ row: storeOrders, placedAtText: sql<string>`${storeOrders.placedAt}::text` })
      .from(storeOrders)
      .where(
        and(
          eq(storeOrders.status, 'pending_etl'),
          cursor === null
            ? undefined
            : sql`(${storeOrders.placedAt}, ${storeOrders.id}) > (${cursor.placedAt}::timestamptz, ${cursor.id}::uuid)`,
        ),
      )
      .orderBy(asc(storeOrders.placedAt), asc(storeOrders.id))
      .limit(limit - clean.length);
    const last = rows.at(-1);
    if (last === undefined) break;
    read += rows.length;
    cursor = { placedAt: last.placedAtText, id: last.row.id };

    for (const { row } of rows) {
      const address: unknown = row.address;
      const parsed = etlOrderSchema.safeParse({
        orderId: row.orderId,
        userId: row.userId,
        placedAt: row.placedAt.toISOString(),
        items: row.items,
        totalCents: row.totalCents,
        customer: { name: row.customerName, address },
      });
      if (!parsed.success) {
        // Issue messages and inputs can echo values; log only paths and codes.
        const reasons = parsed.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
        logger.warn({ orderId: row.orderId, reasons }, 'order failed validation, left pending_etl');
        continue;
      }
      const { customer, ...core } = parsed.data;
      const cleaned = cleanOrderSchema.safeParse({ ...core, state: customer.address.state });
      if (!cleaned.success) {
        const reasons = cleaned.error.issues.map(
          (issue) => `${issue.path.join('.')}:${issue.code}`,
        );
        logger.warn({ orderId: row.orderId, reasons }, 'order failed validation, left pending_etl');
        continue;
      }
      clean.push(cleaned.data);
    }
  }

  if (clean.length === 0) {
    logger.info({ read, loaded: 0, key: null }, 'orders ETL: nothing to load');
    return { loaded: 0, key: null };
  }

  const key = `${ORDERS_PREFIX}${options.now().toISOString()}-${randomUUID()}.ndjson.gz`;
  const body = await gzipAsync(clean.map((order) => `${JSON.stringify(order)}\n`).join(''));
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/x-ndjson',
      ContentEncoding: 'gzip',
    }),
  );

  // Only after the file is stored (D4): a failure here means a rewrite on the next run, not a loss.
  await db
    .update(storeOrders)
    .set({ status: 'loaded', updatedAt: options.now() })
    .where(
      and(
        eq(storeOrders.status, 'pending_etl'),
        inArray(
          storeOrders.orderId,
          clean.map((order) => order.orderId),
        ),
      ),
    );

  logger.info({ read, loaded: clean.length, key }, 'orders loaded');
  return { loaded: clean.length, key };
}
