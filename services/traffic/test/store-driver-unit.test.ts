import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/drivers/http.js';
import { runStoreDriver, SYNTHETIC_CONTACT } from '../src/drivers/store.js';
import { parseCheckoutScenario } from '../src/scenario.js';
import { scenarioInput } from './fixtures.js';

// Store driver logic against HTML fixture strings and a fake fetch: no built store, no Docker
// (002/AC-9.1). The real-store run lives in store-driver.test.ts and skips without a build.

type Layout = 'one-page' | 'multi-step';

interface Post {
  path: string;
  fields: Record<string, string>;
}

interface FakeStoreOptions {
  layout?: Layout | null;
  slugs?: string[];
  /** Answers the final submit with a page instead of the confirmation redirect. */
  refuseOrders?: boolean;
}

function form(inputs: string): string {
  return `<form method="POST"><input type="hidden" name="$ACTION_ID_x"/>${inputs}</form>`;
}

const REDIRECT = (location: string): Response =>
  new Response(null, { status: 303, headers: { location } });

/** An in-memory store that serves the pages the driver walks and records every submit. */
function fakeStore(options: FakeStoreOptions = {}): {
  fetch: FetchLike;
  posts: Post[];
  gets: string[];
} {
  const { layout = 'one-page', slugs = ['red-shirt', 'blue-mug'], refuseOrders = false } = options;
  const posts: Post[] = [];
  const gets: string[] = [];
  const marker = layout === null ? '' : ` data-checkout-layout="${layout}"`;
  const fields = (data: FormData): Record<string, string> =>
    Object.fromEntries(
      [...data].map(([name, value]) => [name, typeof value === 'string' ? value : value.name]),
    );

  const fetchImpl: FetchLike = (input, init) => {
    const url = new URL(input);
    const path = url.pathname + url.search;
    const html = (body: string): Promise<Response> => Promise.resolve(new Response(body));
    if (init?.method === 'POST') {
      const data = fields(init.body as FormData);
      posts.push({ path, fields: data });
      if (path.startsWith('/products/')) return html('<p>added</p>');
      if (path === '/checkout') {
        if (data.name === '') return html(`<main${marker}>invalid</main>`);
        return Promise.resolve(
          refuseOrders ? new Response('<p>nope</p>') : REDIRECT('/checkout/confirmation'),
        );
      }
      if (path === '/checkout?step=1') {
        if (data.name === '')
          return html(
            `<main${marker}>${form('<input name="name"/><input name="address"/>')}</main>`,
          );
        return html(form('<input name="shipping"/><input name="payment"/>'));
      }
      if (path === '/checkout?step=2')
        return html(form('<input type="hidden" name="layout" value="multi-step"/>'));
      return Promise.resolve(
        refuseOrders ? new Response('<p>nope</p>') : REDIRECT('/checkout/confirmation'),
      );
    }
    gets.push(path);
    if (path === '/') {
      return html(
        slugs.map((slug) => `<a href="/products/${slug}">p</a>`).join('') +
          '<a href="/cart">cart</a>',
      );
    }
    if (path.startsWith('/products/'))
      return html(form('<input type="hidden" name="productId" value="prd-1"/>'));
    if (path === '/checkout?step=1')
      return html(form('<input name="name"/><input name="address"/>'));
    if (path === '/checkout') {
      return html(
        `<main${marker}>${form('<input name="name"/><input name="shipping"/><input name="payment"/><select name="state"></select>')}</main>`,
      );
    }
    return html('<h1>confirmed</h1>');
  };
  return { fetch: fetchImpl, posts, gets };
}

const FUNNEL = {
  productViewRate: 1,
  addToCartRate: 1,
  checkoutStartRate: 1,
  checkoutErrorRate: 0,
  conversionRate: 1,
};

function scenarioWith(
  baseline: Partial<typeof FUNNEL> = {},
  extra: Record<string, unknown> = {},
  users = 5,
): ReturnType<typeof parseCheckoutScenario> {
  return parseCheckoutScenario(
    scenarioInput({ users, seed: 7, baseline: { ...FUNNEL, ...baseline }, effects: {}, ...extra }),
  );
}

describe('runStoreDriver with a fake store', () => {
  it('002/AC-9.1: places one-page orders with only synthetic contact data', async () => {
    const store = fakeStore();
    const seen: (string | null)[] = [];
    const result = await runStoreDriver(scenarioWith(), 'http://store.test', {
      fetch: store.fetch,
      onUser: (layout) => seen.push(layout),
    });
    expect(result.ordersPlaced).toBe(5);
    expect(result.usersByVariant).toEqual({ 'one-page': 5 });
    expect(result.unassignedUsers).toBe(0);
    expect(seen).toEqual(Array<string>(5).fill('one-page'));
    const orders = store.posts.filter((post) => post.path === '/checkout');
    expect(orders).toHaveLength(5);
    for (const order of orders) {
      expect(order.fields).toMatchObject({
        name: SYNTHETIC_CONTACT.name,
        address: SYNTHETIC_CONTACT.address,
        city: SYNTHETIC_CONTACT.city,
        shipping: 'standard',
        payment: 'pix',
      });
      expect(order.fields.state).toMatch(/^[A-Z]{2}$/);
    }
    expect(store.posts.some((post) => post.path.startsWith('/products/'))).toBe(true);
  });

  it('002/AC-9.1: walks the three checkout steps on the multi-step layout', async () => {
    const store = fakeStore({ layout: 'multi-step' });
    const result = await runStoreDriver(scenarioWith(), 'http://store.test', {
      fetch: store.fetch,
    });
    expect(result.ordersPlaced).toBe(5);
    expect(result.usersByVariant).toEqual({ 'multi-step': 5 });
    const paths = store.posts
      .map((post) => post.path)
      .filter((path) => path.startsWith('/checkout'));
    for (const step of ['1', '2', '3']) {
      expect(paths.filter((path) => path === `/checkout?step=${step}`)).toHaveLength(5);
    }
    expect(paths).toHaveLength(15);
  });

  it('002/AC-9.1: submits an invalid checkout first when the error rate says so', async () => {
    for (const layout of ['one-page', 'multi-step'] as const) {
      const store = fakeStore({ layout });
      const result = await runStoreDriver(
        scenarioWith({ checkoutErrorRate: 1 }, {}, 3),
        'http://store.test',
        { fetch: store.fetch },
      );
      expect(result.ordersPlaced).toBe(3);
      const empty = store.posts.filter((post) => post.fields.name === '');
      expect(empty).toHaveLength(3);
      // The invalid attempt is always followed by a valid one for the same visitor.
      expect(
        store.posts.filter((post) => post.fields.name === SYNTHETIC_CONTACT.name).length,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it('002/AC-9.1: stops each visitor where the funnel rates say', async () => {
    const stages: [Partial<typeof FUNNEL>, (posts: Post[], gets: string[]) => void][] = [
      [
        { productViewRate: 0, conversionRate: 0 },
        (_posts, gets) => {
          expect(gets).toEqual(Array<string>(4).fill('/'));
        },
      ],
      [
        { addToCartRate: 0, conversionRate: 0 },
        (posts) => {
          expect(posts).toHaveLength(0);
        },
      ],
      [
        { checkoutStartRate: 0, conversionRate: 0 },
        (_posts, gets) => {
          expect(gets).not.toContain('/checkout');
        },
      ],
    ];
    for (const [baseline, check] of stages) {
      const store = fakeStore();
      const seen: (string | null)[] = [];
      const result = await runStoreDriver(scenarioWith(baseline, {}, 4), 'http://store.test', {
        fetch: store.fetch,
        onUser: (layout) => seen.push(layout),
      });
      expect(result.ordersPlaced).toBe(0);
      expect(result.unassignedUsers).toBe(4);
      expect(result.usersByVariant).toEqual({});
      expect(seen).toEqual(Array<null>(4).fill(null));
      check(store.posts, store.gets);
    }
  });

  it('002/AC-9.1: counts users that reach the checkout but do not convert', async () => {
    const store = fakeStore();
    const result = await runStoreDriver(
      scenarioWith({ conversionRate: 0 }, {}, 4),
      'http://store.test',
      { fetch: store.fetch },
    );
    expect(result.ordersPlaced).toBe(0);
    expect(result.usersByVariant).toEqual({ 'one-page': 4 });
    expect(store.posts.filter((post) => post.path === '/checkout')).toHaveLength(0);
  });

  it('002/AC-9.1: never converts when the funnel reach is zero', async () => {
    const store = fakeStore();
    const result = await runStoreDriver(
      scenarioWith({ checkoutStartRate: 0, conversionRate: 0 }, {}, 3),
      'http://store.test',
      { fetch: store.fetch },
    );
    expect(result.ordersPlaced).toBe(0);
  });

  it('002/AC-9.1: applies the conversion lift of the layout the store rendered', async () => {
    const lifted = { 'one-page': { conversionLift: { kind: 'absolute', value: 1 } } };
    const none = await runStoreDriver(
      scenarioWith({ conversionRate: 0 }, { effects: lifted }, 4),
      'http://store.test',
      {
        fetch: fakeStore().fetch,
      },
    );
    expect(none.ordersPlaced).toBe(4);
    const other = await runStoreDriver(
      scenarioWith({ conversionRate: 0 }, { effects: lifted }, 4),
      'http://store.test',
      {
        fetch: fakeStore({ layout: 'multi-step' }).fetch,
      },
    );
    expect(other.ordersPlaced).toBe(0);
  });

  it('002/AC-9.1: fails loudly when the home page has no product link', async () => {
    const seen: (string | null)[] = [];
    await expect(
      runStoreDriver(scenarioWith({}, {}, 1), 'http://store.test', {
        fetch: fakeStore({ slugs: [] }).fetch,
        onUser: (layout) => seen.push(layout),
      }),
    ).rejects.toThrow(/no product link/);
    expect(seen).toEqual([null]);
  });

  it('002/AC-9.1: fails loudly when the checkout page renders no layout', async () => {
    await expect(
      runStoreDriver(scenarioWith({}, {}, 1), 'http://store.test', {
        fetch: fakeStore({ layout: null }).fetch,
      }),
    ).rejects.toThrow(/without a layout/);
  });

  it('002/AC-9.1: fails loudly when the store does not confirm the order', async () => {
    for (const layout of ['one-page', 'multi-step'] as const) {
      await expect(
        runStoreDriver(scenarioWith({}, {}, 1), 'http://store.test', {
          fetch: fakeStore({ layout, refuseOrders: true }).fetch,
        }),
      ).rejects.toThrow(/did not confirm/);
    }
  });

  it('002/AC-9.1: runs visitors with bounded concurrency', async () => {
    const store = fakeStore();
    let active = 0;
    let peak = 0;
    const slow: FetchLike = async (input, init) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      try {
        return await store.fetch(input, init);
      } finally {
        active -= 1;
      }
    };
    const result = await runStoreDriver(
      scenarioWith({}, { rate: { concurrency: 3 } }, 9),
      'http://store.test',
      { fetch: slow },
    );
    expect(result.ordersPlaced).toBe(9);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });
});
