import { BRAZILIAN_STATES } from '@lever/schemas';

import { bernoulli, createRng, deriveSeed, uniformInt, type Rng } from '../random.js';
import { applyLift, type CheckoutScenario } from '../scenario.js';
import type { DriverResult } from './sdk.js';
import { Browser, findForm, type FetchLike } from './http.js';

/**
 * Fixed fictitious checkout data (plan-traffic, T5). Only the UF is drawn; nothing here looks
 * like a real person or address.
 */
export const SYNTHETIC_CONTACT = {
  name: 'Cliente Sintético',
  address: 'Rua Fictícia, 100',
  city: 'Cidade Sintética',
} as const;

export interface StoreDriverOptions {
  fetch?: FetchLike;
  /** Called once per user with the layout the store rendered, or null if it never got there. */
  onUser?: (variantKey: string | null) => void;
}

export interface StoreDriverResult extends DriverResult {
  /** Orders the store confirmed (redirect to the confirmation page). */
  ordersPlaced: number;
}

const LAYOUT_PATTERN = /data-checkout-layout="([a-z-]+)"/;
const PRODUCT_LINK = /href="\/products\/([a-z0-9-]+)"/g;

function contact(rng: Rng): Record<string, string> {
  const state = BRAZILIAN_STATES[uniformInt(rng, 0, BRAZILIAN_STATES.length - 1)] ?? 'SP';
  return { ...SYNTHETIC_CONTACT, state };
}
const DELIVERY = { shipping: 'standard', payment: 'pix' } as const;

async function placeOneStep(browser: Browser, rng: Rng, valid: boolean): Promise<boolean> {
  const page = await browser.get('/checkout');
  const form = findForm(page.html, ['name', 'shipping']);
  const values = valid ? { ...contact(rng), ...DELIVERY } : { ...DELIVERY, name: '' };
  const result = await browser.submit('/checkout', form, values);
  return result.url.endsWith('/checkout/confirmation');
}

async function placeMultiStep(browser: Browser, rng: Rng, valid: boolean): Promise<boolean> {
  const first = await browser.get('/checkout?step=1');
  const step1 = findForm(first.html, ['name', 'address']);
  const second = await browser.submit(
    '/checkout?step=1',
    step1,
    valid ? contact(rng) : { name: '' },
  );
  if (!valid) return false;
  const step2 = findForm(second.html, ['shipping', 'payment']);
  const third = await browser.submit('/checkout?step=2', step2, DELIVERY);
  const step3 = findForm(third.html, ['layout']);
  const result = await browser.submit('/checkout?step=3', step3, {});
  return result.url.endsWith('/checkout/confirmation');
}

/**
 * Opens the checkout, reads the layout the store rendered and places a valid order with it.
 * True when the store confirmed the order (used by the reco-model store mode, plan-quality D3).
 */
export async function placeOrder(browser: Browser, rng: Rng): Promise<boolean> {
  const checkout = await browser.get('/checkout');
  const layout = LAYOUT_PATTERN.exec(checkout.html)?.[1] ?? null;
  if (layout === null) throw new Error('checkout page without a layout');
  return (layout === 'multi-step' ? placeMultiStep : placeOneStep)(browser, rng, true);
}

/**
 * Drives synthetic visitors through the store pages (plan-traffic, D1 b). The store evaluates the
 * experiment and emits every event itself; the generator only reads the layout it rendered and
 * decides, from the scenario, whether the visitor completes the order. Revenue comes from the
 * catalog prices and history cannot be backdated here, so only the conversion effect applies.
 */
export async function runStoreDriver(
  scenario: CheckoutScenario,
  storeUrl: string,
  options: StoreDriverOptions = {},
): Promise<StoreDriverResult> {
  const result: StoreDriverResult = {
    usersByVariant: {},
    unassignedUsers: 0,
    tracked: {},
    ordersPlaced: 0,
  };
  const { baseline } = scenario;
  const reach = baseline.productViewRate * baseline.addToCartRate * baseline.checkoutStartRate;

  const visit = async (index: number): Promise<void> => {
    const rng = createRng(deriveSeed(scenario.seed, index));
    const browser = new Browser(storeUrl, options.fetch);
    let layout: string | null = null;
    try {
      const home = await browser.get('/');
      if (!bernoulli(rng, baseline.productViewRate)) return;
      const slugs = [...home.html.matchAll(PRODUCT_LINK)].map((match) => match[1] ?? '');
      const slug = slugs[uniformInt(rng, 0, slugs.length - 1)];
      if (slug === undefined || slug === '') throw new Error('no product link on the home page');
      const product = await browser.get(`/products/${slug}`);
      if (!bernoulli(rng, baseline.addToCartRate)) return;
      await browser.submit(`/products/${slug}`, findForm(product.html, ['productId']), {});
      if (!bernoulli(rng, baseline.checkoutStartRate)) return;

      const checkout = await browser.get('/checkout');
      layout = LAYOUT_PATTERN.exec(checkout.html)?.[1] ?? null;
      if (layout === null) throw new Error('checkout page without a layout');
      const place = layout === 'multi-step' ? placeMultiStep : placeOneStep;
      if (bernoulli(rng, baseline.checkoutErrorRate)) await place(browser, rng, false);

      const effect = scenario.effects[layout];
      const conversion = applyLift(baseline.conversionRate, effect?.conversionLift);
      if (!bernoulli(rng, reach === 0 ? 0 : conversion / reach)) return;
      if (await place(browser, rng, true)) result.ordersPlaced += 1;
      else throw new Error('the store did not confirm the order');
    } finally {
      options.onUser?.(layout);
      if (layout === null) result.unassignedUsers += 1;
      else result.usersByVariant[layout] = (result.usersByVariant[layout] ?? 0) + 1;
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < scenario.users) {
      const index = next;
      next += 1;
      await visit(index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(scenario.rate.concurrency, scenario.users) }, worker),
  );
  return result;
}
