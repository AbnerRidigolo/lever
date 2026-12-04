import { createDb, runMigrations } from '@lever/db';
import postgres from 'postgres';

import { ADMIN_DATABASE_URL, STUB_E2E_DATABASE, STUB_E2E_DATABASE_URL } from './env';

/** Recreates the database of the stub E2E tests and applies the migrations of @lever/db. */
export default async function globalSetup(): Promise<void> {
  const admin = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${STUB_E2E_DATABASE} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${STUB_E2E_DATABASE}`);
  } finally {
    await admin.end();
  }
  const { db, close } = createDb(STUB_E2E_DATABASE_URL, { maxConnections: 1 });
  try {
    await runMigrations(db);
  } finally {
    await close();
  }
}
