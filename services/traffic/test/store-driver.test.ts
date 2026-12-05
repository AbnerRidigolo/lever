import { createDb, runMigrations, seed, storeOrders } from '@lever/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runStoreDriver, SYNTHETIC_CONTACT, type StoreDriverResult } from '../src/drivers/store.js';
import { parseCheckoutScenario } from '../src/scenario.js';
import { scenarioInput } from './fixtures.js';
import { POSTGRES_IMAGE } from './postgres-image.js';
import { freePort } from './service-process.js';
import { STORE_BUILT, StoreProcess } from './store-process.js';

// Store mode against the built store in stub mode, with a real Postgres for store_orders
// (plan-traffic, T5). The stub serves the control layout unless LEVER_STUB_OVERRIDES forces one.

let container: StartedPostgreSqlContainer;
let database: ReturnType<typeof createDb>;
const stores: StoreProcess[] = [];
let onePage: StoreDriverResult;
let multiStep: StoreDriverResult;

// Everyone who reaches the checkout converts, so every visitor there places an order.
const scenario = parseCheckoutScenario(
  scenarioInput({
    users: 12,
    seed: 5,
    baseline: {
      productViewRate: 1,
      addToCartRate: 1,
      checkoutStartRate: 1,
      checkoutErrorRate: 0.5,
      conversionRate: 0.75,
    },
    effects: {},
    rate: { concurrency: 4 },
  }),
);

async function startStore(overrides = ''): Promise<StoreProcess> {
  const store = new StoreProcess(container.getConnectionUri(), await freePort(), overrides);
  stores.push(store);
  await store.start();
  return store;
}

describe.skipIf(!STORE_BUILT)(
  'runStoreDriver (skipped: apps/store is not built; run `pnpm --filter @lever/store build` first)',
  () => {
    beforeAll(async () => {
      container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
      database = createDb(container.getConnectionUri(), { maxConnections: 2 });
      await runMigrations(database.db);
      // The store reads its catalog from `products` since spec 003 (store-003 D8).
      await seed(database.db);
      const [first, second] = await Promise.all([
        startStore(),
        startStore(JSON.stringify({ experiments: { 'checkout-layout': 'multi-step' } })),
      ]);
      onePage = await runStoreDriver(scenario, first.url);
      multiStep = await runStoreDriver({ ...scenario, seed: 6 }, second.url);
    }, 300_000);

    afterAll(async () => {
      await Promise.allSettled(stores.map((store) => store.stop()));
      await database.close();
      await container.stop();
    });

    it('002/AC-9.1: store driver completes purchases that land in store_orders', async () => {
      expect(onePage.usersByVariant).toEqual({ 'one-page': 12 });
      expect(multiStep.usersByVariant).toEqual({ 'multi-step': 12 });
      expect(onePage.ordersPlaced).toBeGreaterThan(0);
      expect(multiStep.ordersPlaced).toBeGreaterThan(0);
      const rows = await database.db.select().from(storeOrders);
      expect(rows).toHaveLength(onePage.ordersPlaced + multiStep.ordersPlaced);
    });

    it('002/AC-9.1: store driver never fills real-looking personal data', async () => {
      const rows = await database.db.select().from(storeOrders);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.customerName).toBe(SYNTHETIC_CONTACT.name);
        expect(row.address).toMatchObject({
          street: SYNTHETIC_CONTACT.address,
          city: SYNTHETIC_CONTACT.city,
        });
      }
    });
  },
);
