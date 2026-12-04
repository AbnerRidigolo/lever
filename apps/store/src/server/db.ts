import { createDb, type Database, type DbConnection } from '@lever/db';

import { storeEnv } from './env';

const GLOBAL_KEY = '__leverStoreDb';
type GlobalWithDb = typeof globalThis & { [GLOBAL_KEY]?: DbConnection };

/**
 * Postgres of the store, where completed orders are written (store-002, D4). One pool per
 * process, kept across hot reloads of `next dev`. `DATABASE_URL` is required here, not at
 * start-up, so pages that never place an order run without a database (D6).
 */
export function storeDb(): Database {
  const scope = globalThis as GlobalWithDb;
  const existing = scope[GLOBAL_KEY];
  if (existing !== undefined) return existing.db;
  const url = storeEnv().DATABASE_URL;
  if (url === undefined) throw new Error('DATABASE_URL is required to place an order');
  const created = createDb(url, { maxConnections: 5 });
  scope[GLOBAL_KEY] = created;
  return created.db;
}
