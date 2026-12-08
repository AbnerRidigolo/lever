import { createDb, storeOrders } from '@lever/db';
import {
  eventPropertiesSchema,
  purchasePropertiesSchema,
  type EventProperties,
} from '@lever/schemas';
import type { Database } from '@lever/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import type { LeverAdapter } from '@/lever/adapter';
import { withSafety } from '@/lever/decorate';
import { viewCart } from '@/server/cart';
import { createOrder, type Contact, type Delivery } from '@/server/checkout';
import { COOKIES } from '@/server/cookies';
import { placeOrder, purchaseProperties, type CookieWriter } from '@/server/place-order';

import { startTestDb } from './db';
import { USER, captureLogger } from './helpers';
import { testCatalog } from './catalog-fixture';

const contact: Contact = {
  name: 'Pessoa Ficticia Teste',
  address: 'Rua Imaginaria Exemplo, 100',
  city: 'Cidade Demo Ficticia',
  state: 'SP',
};
const delivery: Delivery = { shipping: 'express', payment: 'pix' };

const database = startTestDb();

interface Tracked {
  name: string;
  userId: string;
  properties: EventProperties | undefined;
}

/** A typed adapter that only records tracked events, wrapped as in `getLever`. */
function capturingLever() {
  const tracked: Tracked[] = [];
  const { logger, lines } = captureLogger();
  const adapter: LeverAdapter = {
    getFlag: (_key, _user, defaultValue) => Promise.resolve(defaultValue),
    getVariant: (_key, _user, fallback) => Promise.resolve(fallback),
    track: (name, user, properties) => {
      tracked.push({ name, userId: user.id, properties });
    },
    eventMetrics: () => null,
    configAgeSeconds: () => null,
    configVersion: () => null,
  };
  const lever = withSafety(adapter, {
    logger,
    observer: { evaluated: () => undefined, failed: () => undefined },
  });
  return { tracked, lines, logger, lever };
}

function cookieJar() {
  const writes: string[] = [];
  const jar: CookieWriter = {
    set: (name) => writes.push(`set:${name}`),
    delete: (name) => writes.push(`delete:${name}`),
  };
  return { jar, writes };
}

function cartView() {
  const [first] = testCatalog.list();
  if (first === undefined) throw new Error('empty catalog');
  return viewCart([{ productId: first.id, quantity: 2 }], testCatalog.findById);
}

function run(options: {
  newNumber: () => string;
  layout?: 'one-page' | 'multi-step';
  getDb?: () => Database;
  orderOutcome?: (outcome: 'persisted' | 'failed') => void;
}) {
  const lever = capturingLever();
  const cookies = cookieJar();
  const deps = {
    getDb: options.getDb ?? database.db,
    track: (name: string, properties: EventProperties) => {
      lever.lever.track(name, USER, properties);
    },
    cookies: cookies.jar,
    logger: lever.logger,
    newNumber: options.newNumber,
    ...(options.orderOutcome === undefined ? {} : { orderOutcome: options.orderOutcome }),
  };
  const cart = cartView();
  const result = placeOrder(deps, {
    cart,
    contact,
    delivery,
    layout: options.layout ?? 'one-page',
    userId: USER.id,
  });
  return { result, cart, ...lever, ...cookies };
}

describe('placeOrder (store-002 T3)', () => {
  it('002/AC-10.2: purchase is tracked with orderId and revenueCents after the order is stored', async () => {
    const run1 = run({ newNumber: () => 'LV-PPPPPPP2', layout: 'multi-step' });
    const result = await run1.result;

    expect(result.status).toBe('placed');
    const [row] = await database
      .db()
      .select()
      .from(storeOrders)
      .where(eq(storeOrders.orderId, 'LV-PPPPPPP2'));
    expect(row?.totalCents).toBe(run1.cart.totalCents + 1990);
    expect(run1.tracked).toEqual([
      {
        name: 'purchase',
        userId: USER.id,
        properties: {
          orderId: 'LV-PPPPPPP2',
          revenueCents: run1.cart.totalCents + 1990,
          itemCount: 2,
          layout: 'multi-step',
          productIds: [run1.cart.lines[0]?.product.id],
        },
      },
    ]);
    expect(run1.writes).toEqual([
      `set:${COOKIES.lastOrder}`,
      `delete:${COOKIES.cart}`,
      `delete:${COOKIES.checkout}`,
    ]);
  });

  it('002/AC-10.2: a retried order number is the one tracked and shown', async () => {
    await run({ newNumber: () => 'LV-RRRRRRR2' }).result;
    const numbers = ['LV-RRRRRRR2', 'LV-SSSSSSS2'];
    const second = run({ newNumber: () => numbers.shift() ?? 'LV-TTTTTTT2' });
    const result = await second.result;
    expect(result).toMatchObject({ status: 'placed', order: { number: 'LV-SSSSSSS2' } });
    expect(second.tracked[0]?.properties).toMatchObject({ orderId: 'LV-SSSSSSS2' });
  });

  it('002/AC-10.2: when the insert fails the checkout fails, the cart is kept and no purchase is tracked', async () => {
    await run({ newNumber: () => 'LV-FFFFFFF2' }).result;
    // Same number twice: the retry collides too, a real error from Postgres.
    const failing = run({ newNumber: () => 'LV-FFFFFFF2' });
    expect(await failing.result).toEqual({ status: 'persist_failed' });

    expect(failing.writes).toEqual([]);
    expect(failing.tracked.map((event) => event.name)).toEqual(['checkout_error']);
    expect(failing.tracked.some((event) => event.name === 'purchase')).toBe(false);
    expect(
      await database.db().select().from(storeOrders).where(eq(storeOrders.orderId, 'LV-FFFFFFF2')),
    ).toHaveLength(1);
  });

  it('002/AC-10.1: checkout_error is tracked with layout and reason', async () => {
    await run({ newNumber: () => 'LV-EEEEEEE2' }).result;
    const failing = run({ newNumber: () => 'LV-EEEEEEE2', layout: 'multi-step' });
    await failing.result;
    expect(failing.tracked).toEqual([
      {
        name: 'checkout_error',
        userId: USER.id,
        properties: { layout: 'multi-step', reason: 'persist_failed' },
      },
    ]);
  });

  it('no tracked event nor log line contains the customer name, street or city', async () => {
    const ok = run({ newNumber: () => 'LV-NNNNNNN2' });
    await ok.result;
    await run({ newNumber: () => 'LV-NNNNNNN2' }).result;
    const failing = run({ newNumber: () => 'LV-NNNNNNN2' });
    await failing.result;

    for (const captured of [ok, failing]) {
      const everything = JSON.stringify([captured.tracked, captured.lines]);
      expect(everything).not.toContain(contact.name);
      expect(everything).not.toContain(contact.address);
      expect(everything).not.toContain(contact.city);
    }
    expect(failing.lines.some((line) => line.msg === 'order could not be stored')).toBe(true);
  });

  it('002/AC-10.2: a DB factory that throws (no DATABASE_URL) is a persist failure', async () => {
    const failing = run({
      newNumber: () => 'LV-GGGGGGG2',
      getDb: () => {
        throw new Error('DATABASE_URL is required to place an order');
      },
    });
    expect(await failing.result).toEqual({ status: 'persist_failed' });
    expect(failing.writes).toEqual([]);
    expect(failing.tracked).toEqual([
      {
        name: 'checkout_error',
        userId: USER.id,
        properties: { layout: 'one-page', reason: 'persist_failed' },
      },
    ]);
    expect(failing.lines.some((line) => line.msg === 'order could not be stored')).toBe(true);
  });

  it('002/AC-10.2: a persist failure that is not a collision is handled the same way', async () => {
    // A real pool that was closed: the driver throws a generic error on the first query.
    const closed = createDb(database.url(), { maxConnections: 1 });
    await closed.close();
    const failing = run({ newNumber: () => 'LV-HHHHHHH2', getDb: () => closed.db });
    expect(await failing.result).toEqual({ status: 'persist_failed' });
    expect(failing.writes).toEqual([]);
    expect(failing.tracked.map((event) => event.name)).toEqual(['checkout_error']);
    const logged = JSON.stringify(failing.lines);
    expect(logged).not.toContain(contact.name);
    expect(logged).not.toContain(contact.address);
    expect(logged).not.toContain(contact.city);
  });

  it('order outcome is reported as persisted after the insert and as failed when it fails', async () => {
    const outcomes: string[] = [];
    const orderOutcome = (outcome: string) => outcomes.push(outcome);

    await run({ newNumber: () => 'LV-OOOOOOO2', orderOutcome }).result;
    await run({ newNumber: () => 'LV-OOOOOOO2', orderOutcome }).result;
    expect(outcomes).toEqual(['persisted', 'failed']);
  });

  it('003/Q10: purchase carries the distinct product ids of the order', () => {
    const cart = viewCart(
      [
        { productId: 'prd-0019', quantity: 1 },
        { productId: 'prd-0001', quantity: 3 },
        { productId: 'prd-0019', quantity: 2 },
      ],
      testCatalog.findById,
    );
    const order = createOrder({ cart, delivery, layout: 'one-page', number: 'LV-QQQQQQQ3' });
    const properties = purchaseProperties(order, cart);
    expect(properties.productIds).toEqual(['prd-0019', 'prd-0001']);
    expect(eventPropertiesSchema.safeParse(properties).success).toBe(true);
    expect(properties).toMatchObject({ orderId: 'LV-QQQQQQQ3', itemCount: 6 });
  });

  it('003/Q10: an empty productIds list on a purchase is rejected', () => {
    const base = { orderId: 'LV-EEEEEEE3', revenueCents: 100, itemCount: 1, layout: 'one-page' };
    expect(purchasePropertiesSchema.safeParse({ ...base, productIds: [] }).success).toBe(false);
    expect(purchasePropertiesSchema.safeParse(base).success).toBe(true);
  });
});
