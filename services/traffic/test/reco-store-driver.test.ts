import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/drivers/http.js';
import {
  parseShowcase,
  productSlug,
  runRecoStoreDriver,
  type ParsedShowcase,
} from '../src/drivers/reco-store.js';
import { TrafficRunError } from '../src/drivers/sdk.js';
import { loadTrafficEnv } from '../src/env.js';
import { createTrafficMetrics } from '../src/metrics.js';
import { trafficReportSchema } from '../src/report.js';
import { runTraffic, type RunDeps } from '../src/run.js';
import { fakeCatalog, recoScenario } from './reco-fixtures.js';

// Store mode of the reco-model scenario (plan-quality D3, T3): the driver reads the showcase the
// store rendered, decides clicks with the preference model and follows the click link. HTML
// fixtures and a fake fetch: no built store, no Docker.

const catalog = fakeCatalog(40);
const base = recoScenario();
const scenario = recoScenario({
  users: 30,
  recommendation: {
    ...base.recommendation,
    slots: ['home', 'product_page'],
    rates: { sessionRate: 1, baseCtr: 0.8, basePurchase: 0.4 },
    variantModels: { v1: 'two-tower-v1', v2: 'two-tower-v2' },
  },
});

const escape = (value: string): string => value.replaceAll('&', '&amp;');

/** A showcase card as apps/store renders it (product-card.tsx, reco/events.ts clickHref). */
function card(id: string, productId: string, position: number, slot: string, model: string) {
  const query = new URLSearchParams({ p: productId, pos: String(position), s: slot, m: model });
  return `<a href="${escape(`/r/${id}?${query.toString()}`)}" data-testid="reco-card" class="c"><h3>x</h3></a>`;
}

function showcaseHtml(id: string, slot: string, model: string, productIds: string[]): string {
  const cards = productIds.map((p, i) => card(id, p, i + 1, slot, model)).join('');
  return `<section aria-labelledby="reco-${slot}" data-testid="recommendations" data-slot="${slot}"><h2>Recomendados para você</h2><div>${cards}</div></section>`;
}

const FORM = (inputs: string) =>
  `<form method="POST"><input type="hidden" name="$ACTION_ID_x"/>${inputs}</form>`;

interface FakeStoreOptions {
  /** Model version the store shows to a visitor; the visitor never sees anything else of it. */
  modelFor: (visitor: number) => string;
  /** Leaves the showcase out of every page. */
  omit?: boolean;
}

/**
 * An in-memory store: each Browser gets a visitor id cookie; the home page and product pages
 * show a showcase of the same products for every model version, so behaviour cannot depend on it.
 */
function fakeStore(options: FakeStoreOptions) {
  const gets: string[] = [];
  const clicks: { productId: string; position: number; slot: string; model: string }[] = [];
  const posts: string[] = [];
  let visitors = 0;
  let recommendations = 0;
  const products = catalog.products.slice(0, 8).map((p) => p.productId);

  const fetchImpl: FetchLike = (input, init) => {
    const url = new URL(input);
    const path = url.pathname + url.search;
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    let visitor = Number(/visitor=(\d+)/.exec(cookie)?.[1] ?? Number.NaN);
    const headers = new Headers();
    if (Number.isNaN(visitor)) {
      visitor = visitors++;
      headers.append('set-cookie', `visitor=${String(visitor)}; Path=/`);
    }
    const page = (body: string) =>
      Promise.resolve(new Response(`<html><body>${body}</body></html>`, { headers }));
    const redirect = (location: string) => {
      headers.set('location', location);
      return Promise.resolve(new Response(null, { status: 303, headers }));
    };
    if (init?.method === 'POST') {
      posts.push(path);
      if (path === '/checkout') return redirect('/checkout/confirmation');
      return page('<p>added</p>');
    }
    gets.push(path);
    const model = options.modelFor(visitor);
    const showcase = (slot: string) => {
      if (options.omit === true) return '';
      recommendations += 1;
      const id = `00000000-0000-4000-8000-${String(recommendations).padStart(12, '0')}`;
      return showcaseHtml(id, slot, model, products);
    };
    if (url.pathname === '/') return page(`<main>home</main>${showcase('home')}`);
    if (url.pathname.startsWith('/r/')) {
      const q = url.searchParams;
      const productId = q.get('p') ?? '';
      clicks.push({
        productId,
        position: Number(q.get('pos')),
        slot: q.get('s') ?? '',
        model: q.get('m') ?? '',
      });
      const product = catalog.byId.get(productId);
      return redirect(`/products/${productSlug(product?.name ?? '', productId)}`);
    }
    if (url.pathname.startsWith('/products/'))
      return page(`${FORM('<input name="productId"/>')}${showcase('product_page')}`);
    if (url.pathname === '/checkout')
      return page(
        `<main data-checkout-layout="one-page">${FORM('<input name="name"/><input name="shipping"/>')}</main>`,
      );
    if (url.pathname === '/checkout/confirmation') return page('<p>ok</p>');
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  return { fetch: fetchImpl, gets, clicks, posts };
}

describe('parseShowcase', () => {
  it('003/AC-6.5: extracts recommendationId, model version, items and positions of the rendered slot', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const html = `${showcaseHtml(id, 'home', 'two-tower-v1', ['prd-0003', 'prd-0001'])}<a href="/products/x-0002" data-testid="product-card">y</a>`;
    const parsed = parseShowcase(html, 'home');
    expect(parsed).toEqual<ParsedShowcase>({
      recommendationId: id,
      modelVersion: 'two-tower-v1',
      items: [
        { productId: 'prd-0003', position: 1, href: expect.stringMatching(/^\/r\//) as string },
        { productId: 'prd-0001', position: 2, href: expect.stringMatching(/^\/r\//) as string },
      ],
    });
    expect(parsed?.items[0]?.href).toContain('&pos=1&');
  });

  it('003/AC-6.6: a page without the showcase of that slot has none', () => {
    expect(parseShowcase('<main>home</main>', 'home')).toBeNull();
    const other = showcaseHtml('00000000-0000-4000-8000-000000000001', 'home', 'v', ['prd-0001']);
    expect(parseShowcase(other, 'product_page')).toBeNull();
  });
});

describe('productSlug', () => {
  it('003/AC-6.5: matches the store slug rule (name plus the productId number)', () => {
    expect(productSlug('Luminária Aurora', 'prd-0007')).toBe('luminaria-aurora-0007');
    expect(productSlug('***', 'prd-0010')).toBe('0010');
  });
});

describe('runRecoStoreDriver', () => {
  it('003/AC-6.5: visits the slots, follows the click link of the chosen cards and buys through the store', async () => {
    const store = fakeStore({ modelFor: () => 'two-tower-v1' });
    const result = await runRecoStoreDriver(scenario, 'http://store.test', {
      catalog,
      fetch: store.fetch,
    });
    expect(store.gets.filter((path) => path === '/')).toHaveLength(scenario.users);
    expect(store.clicks.length).toBeGreaterThan(0);
    expect(result.tally.clicks).toBe(store.clicks.length);
    expect(result.tracked.reco_click).toBe(store.clicks.length);
    expect(result.tally.impressions).toBe(result.tally.sessions * 8);
    expect(store.clicks.every((click) => click.model === 'two-tower-v1')).toBe(true);
    expect(result.tally.purchases).toBeGreaterThan(0);
    expect(store.posts.filter((path) => path === '/checkout')).toHaveLength(result.tally.purchases);
    expect(result.usersByVariant).toEqual({ v1: scenario.users });
  });

  it('003/AC-7.3: the behaviour never reads the variant: other model versions, same clicks', async () => {
    const a = fakeStore({ modelFor: () => 'two-tower-v1' });
    const b = fakeStore({
      modelFor: (visitor) => (visitor % 2 === 0 ? 'two-tower-v2' : 'other-v9'),
    });
    const first = await runRecoStoreDriver(scenario, 'http://store.test', {
      catalog,
      fetch: a.fetch,
    });
    const second = await runRecoStoreDriver(scenario, 'http://store.test', {
      catalog,
      fetch: b.fetch,
    });
    const strip = (clicks: typeof a.clicks) => clicks.map(({ model: _model, ...rest }) => rest);
    expect(strip(b.clicks)).toEqual(strip(a.clicks));
    expect(second.tally.clicks).toBe(first.tally.clicks);
    expect(second.tally.purchases).toBe(first.tally.purchases);
    // Reporting only: the model version shown maps back to a variant, or to none.
    expect(second.usersByVariant.v2).toBe(scenario.users / 2);
    expect(second.unassignedUsers).toBe(scenario.users / 2);
  });

  it('003/AC-6.6: pages without a showcase count as omitted, with no click', async () => {
    const store = fakeStore({ modelFor: () => 'two-tower-v1', omit: true });
    const result = await runRecoStoreDriver(scenario, 'http://store.test', {
      catalog,
      fetch: store.fetch,
    });
    expect(store.clicks).toEqual([]);
    expect(result.tally.sessions).toBe(0);
    expect(result.showcasesOmitted).toBe(scenario.users * 2);
    expect(result.unassignedUsers).toBe(scenario.users);
  });

  it('003/AC-6.5: a click that does not land on a product page fails the run', async () => {
    const store = fakeStore({ modelFor: () => 'two-tower-v1' });
    const broken: FetchLike = (input, init) =>
      new URL(input).pathname.startsWith('/r/')
        ? Promise.resolve(new Response(null, { status: 303, headers: { location: '/' } }))
        : store.fetch(input, init);
    await expect(
      runRecoStoreDriver(scenario, 'http://store.test', { catalog, fetch: broken }),
    ).rejects.toThrow(TrafficRunError);
  });
});

describe('runTraffic in store mode (reco-model)', () => {
  const env = loadTrafficEnv({
    LEVER_API_KEY: 'lvr_dev_test',
    LEVER_STORE_URL: 'http://store.test',
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
  });
  const deps = (fetch: FetchLike): RunDeps => ({
    env,
    logger: pino({ level: 'silent' }),
    metrics: createTrafficMetrics(),
    loadCatalog: () => Promise.resolve(catalog),
    storeFetch: fetch,
    clock: () => new Date('2026-12-09T00:00:00Z'),
  });

  it('003/AC-6.5: store mode no longer refuses reco-model and reports the store run', async () => {
    const store = fakeStore({ modelFor: () => 'two-tower-v2' });
    const report = await runTraffic(scenario, 'store', deps(store.fetch), 'experiment');
    expect(trafficReportSchema.parse(report).mode).toBe('store');
    expect(report.sdk).toBeNull();
    expect(report.reco?.clicks).toBe(store.clicks.length);
    expect(report.reco?.responsesByFallback).toEqual({
      unknown: report.reco?.sessions,
      omitted: 0,
    });
    expect(report.users.byVariant).toEqual({ v2: scenario.users });
  });

  it('003/AC-6.5: the history phase stays in sdk mode', async () => {
    const store = fakeStore({ modelFor: () => 'two-tower-v1' });
    await expect(runTraffic(scenario, 'store', deps(store.fetch), 'history')).rejects.toThrow(
      /history phase runs in sdk mode/,
    );
  });
});
