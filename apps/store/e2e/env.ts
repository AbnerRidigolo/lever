// Port of the store in the E2E tests (store plan, D10): 3102, apart from the console's 3100.
export const STORE_URL = 'http://localhost:3102';

/** Fake recommendation service of the stub E2E (e2e/fake-reco.ts). */
export const FAKE_RECO_URL = 'http://127.0.0.1:4105';

/** Postgres server of the E2E tests: DATABASE_URL, or the local compose one (fictitious password). */
export const ADMIN_DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://lever:lever-local-password@localhost:5432/lever';

/**
 * Database of the stub E2E tests (completing an order writes to store_orders, store-002 D6).
 * Its own database, apart from lever_e2e (console) and lever_store_e2e (SDK flows), so no
 * suite depends on the order the others run in.
 */
export const STUB_E2E_DATABASE = 'lever_store_stub_e2e';
const stubUrl = new URL(ADMIN_DATABASE_URL);
stubUrl.pathname = `/${STUB_E2E_DATABASE}`;
export const STUB_E2E_DATABASE_URL = stubUrl.toString();
