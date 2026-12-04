import { createDb, storeOrders } from '@lever/db';
import { expect, test, type Browser } from '@playwright/test';
import { eq } from 'drizzle-orm';

import { STORE_URL } from '../env';
import { FIRST_PRODUCT, fillContact } from '../helpers';

import { collectorAccepted, receivedEvents, type ReceivedEvent } from './collector';
import {
  AUTHOR_PENDING_REASON,
  AUTHOR_READY,
  SDK_E2E_DATABASE_URL,
  STORE_NO_EVENTS_URL,
} from './env';

// store-002 T6: the store sends its business events to the real collector (through a recording
// proxy), writes the order to store_orders and does not slow the pages down. Synthetic data only.

const SESSION_UID = '5e2d9c1a-7b3f-4a68-8d10-2f4c6b9e0a11';
const PERSONAL = ['Pessoa Fictícia', 'Rua Imaginária', 'Cidade Demo'];
const SIX_EVENTS = [
  'page_view',
  'product_view',
  'add_to_cart',
  'checkout_start',
  'checkout_error',
  'purchase',
];

interface Journey {
  orderNumber: string;
  acceptedBefore: number;
  events: ReceivedEvent[];
}

let journey: Journey | undefined;

/** One visit: browse, add to cart, a rejected checkout form, then the order. */
async function shop(browser: Browser): Promise<string> {
  const context = await browser.newContext({ locale: 'pt-BR' });
  try {
    await context.addCookies([{ name: 'lever_uid', value: SESSION_UID, url: STORE_URL }]);
    const page = await context.newPage();
    await page.goto(`${STORE_URL}/`);
    await page.goto(`${STORE_URL}/products/${FIRST_PRODUCT.slug}`);
    await page.getByRole('button', { name: 'Adicionar ao carrinho' }).click();
    await expect(page.getByRole('status')).toHaveText('Adicionado ao carrinho.');
    await page.goto(`${STORE_URL}/cart`);
    await page.goto(`${STORE_URL}/checkout`);

    // The browser would stop an empty form: skip its validation to reach the server's.
    await page.evaluate(() => {
      for (const form of document.forms) form.noValidate = true;
    });
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await expect(page).toHaveURL(/\/checkout\?error=1$/);

    await fillContact(page);
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await expect(page).toHaveURL(/\/checkout\/confirmation$/);
    return (await page.getByTestId('order-number').textContent()) ?? '';
  } finally {
    await context.close();
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser, request }) => {
  const acceptedBefore = await collectorAccepted(request, 'track');
  const orderNumber = await shop(browser);
  // The SDK sends in batches (5 s by default): wait until the collector has all six names.
  await expect
    .poll(
      async () => {
        const names = new Set(
          (await receivedEvents(request))
            .filter((event) => event.userId === SESSION_UID)
            .map((event) => event.name),
        );
        return SIX_EVENTS.every((name) => names.has(name));
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBe(true);
  journey = {
    orderNumber,
    acceptedBefore,
    events: (await receivedEvents(request)).filter((event) => event.userId === SESSION_UID),
  };
});

function theJourney(): Journey {
  if (journey === undefined) throw new Error('the shopping journey did not run');
  return journey;
}

test('002/AC-10.1: the collector accepts the six store events for the session user', async ({
  request,
}) => {
  const { events, acceptedBefore, orderNumber } = theJourney();
  const tracks = events.filter((event) => event.type === 'track');
  expect(new Set(tracks.map((event) => event.name))).toEqual(new Set(SIX_EVENTS));

  const byName = (name: string) => tracks.find((event) => event.name === name);
  expect(byName('add_to_cart')?.properties).toEqual({ productId: FIRST_PRODUCT.id, quantity: 1 });
  expect(byName('product_view')?.properties).toEqual({ productId: FIRST_PRODUCT.id });
  expect(byName('checkout_error')?.properties).toEqual({
    layout: 'one-page',
    reason: 'invalid_form',
  });
  expect(byName('purchase')?.properties).toMatchObject({
    orderId: orderNumber,
    layout: 'one-page',
  });

  // The collector counted them as accepted.
  await expect
    .poll(async () => (await collectorAccepted(request, 'track')) - acceptedBefore, {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(tracks.length);

  // No personal data left Postgres.
  const everything = JSON.stringify(events);
  for (const value of PERSONAL) expect(everything).not.toContain(value);
});

test('002/AC-10.2: the order appears in store_orders as pending_etl', async () => {
  const { orderNumber, events } = theJourney();
  const { db, close } = createDb(SDK_E2E_DATABASE_URL, { maxConnections: 1 });
  try {
    const rows = await db.select().from(storeOrders).where(eq(storeOrders.orderId, orderNumber));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'pending_etl',
      userId: SESSION_UID,
      customerName: 'Pessoa Fictícia',
    });
    // The purchase event reports the same order and the same total.
    const purchase = events.find((event) => event.name === 'purchase');
    expect(purchase?.properties).toMatchObject({
      orderId: orderNumber,
      revenueCents: rows[0]?.totalCents,
    });
  } finally {
    await close();
  }
});

// KNOWN GAP (AC-10.3): the spec asks for exposures of the experiment `checkout-layout` AND of
// the flag `new-banner`. The SDK emits exposures only from `getVariant`, never from `getFlag`
// (packages/sdk/src/client.ts), so `new-banner` exposures cannot reach the collector and this
// test covers `checkout-layout` only. The fix is the author's call: amend AC-10.3 to experiment
// exposures, or add flag exposures to the SDK. The `new-banner` check is the fixme below.
test.fixme('002/AC-10.3: new-banner flag exposure reaches the collector', async () => {
  // Reason: the SDK emits no exposure for flags (getFlag), pending the author's decision (I1).
  // Intentionally empty until the SDK or the spec changes.
});

test('002/AC-10.3: checkout-layout exposure reaches the collector', async ({
  browser,
  request,
}) => {
  // The exposure exists only when the author's evaluation assigns a variant.
  test.skip(!AUTHOR_READY, AUTHOR_PENDING_REASON);
  const before = await collectorAccepted(request, 'exposure');
  await shop(browser);
  await expect
    .poll(async () => collectorAccepted(request, 'exposure'), { timeout: 30_000 })
    .toBeGreaterThan(before);
  const exposures = (await receivedEvents(request)).filter((event) => event.type === 'exposure');
  expect(exposures.some((event) => event.experimentKey === 'checkout-layout')).toBe(true);
});

const SAMPLES = 150;

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
}

test('002/AC-10.4: p95 of store pages with events on stays within 5 ms of events off', async ({
  request,
}) => {
  test.setTimeout(120_000);
  // The product page is the worst case among the store pages: it sends two events per view
  // (page_view and product_view), the other pages send one.
  const route = `/products/${FIRST_PRODUCT.slug}`;
  const headers = { cookie: `lever_uid=${SESSION_UID}` };
  const timed = async (base: string): Promise<number> => {
    const start = performance.now();
    const response = await request.get(`${base}${route}`, { headers });
    expect(response.status()).toBe(200);
    await response.body();
    return performance.now() - start;
  };

  // Warm up both servers, then alternate the requests so noise hits both the same way.
  for (let i = 0; i < 10; i++) {
    await timed(STORE_URL);
    await timed(STORE_NO_EVENTS_URL);
  }
  const on: number[] = [];
  const off: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    on.push(await timed(STORE_URL));
    off.push(await timed(STORE_NO_EVENTS_URL));
  }

  const [withEvents, withoutEvents] = [p95(on), p95(off)];
  test.info().annotations.push({
    type: 'p95',
    description: `events on ${withEvents.toFixed(1)} ms, off ${withoutEvents.toFixed(1)} ms`,
  });
  expect(withEvents - withoutEvents).toBeLessThanOrEqual(5);
});
