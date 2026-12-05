import { eventPropertiesSchema, type EventProperties, type UserContext } from '@lever/schemas';
import { isValidElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { viewCart, type CartView } from '@/server/cart';
import type { Identity } from '@/server/user';

import { USER } from './helpers';
import { testCatalog } from './catalog-fixture';

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect:${to}`);
  }
}

interface Tracked {
  name: string;
  userId: string;
  properties: EventProperties | undefined;
}

const ACCOUNT_USER: UserContext = { id: 'acct_demo-0001', attributes: { country: 'BR' } };

interface MockState {
  tracked: Tracked[];
  identity: Identity | undefined;
  cart: CartView;
  draft: string | undefined;
  searchParams: Record<string, string>;
}

const mocks = vi.hoisted((): MockState => ({
  tracked: [],
  identity: undefined,
  cart: { lines: [], itemCount: 0, totalCents: 0 },
  draft: undefined,
  searchParams: {},
}));

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === 'lever_checkout' && mocks.draft !== undefined
          ? { name, value: mocks.draft }
          : undefined,
      set: () => undefined,
      delete: () => undefined,
    }),
}));
vi.mock('@/catalog/store-catalog', async () => {
  const { testCatalog: catalog } = await import('./catalog-fixture');
  return { getCatalog: () => Promise.resolve(catalog) };
});
vi.mock('@/server/context', () => ({ getIdentity: () => Promise.resolve(mocks.identity) }));
vi.mock('@/lever/index', () => ({
  getLever: () =>
    Promise.resolve({
      track: (name: string, user: UserContext, properties?: EventProperties) => {
        mocks.tracked.push({ name, userId: user.id, properties });
      },
    }),
  getCheckoutLayout: () => Promise.resolve('one-page'),
}));
vi.mock('@/server/cart-cookie', () => ({
  readCartView: () => Promise.resolve(mocks.cart),
  readCart: () => Promise.resolve([]),
  writeCart: () => Promise.resolve(),
}));
vi.mock('@/server/db', () => ({
  storeDb: () => {
    throw new Error('DATABASE_URL is required to place an order');
  },
}));
vi.mock('@/server/logger', async () => {
  const { pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});

const { TrackPageView, pagePath } = await import('@/components/track-page-view');
const { default: ProductPage } = await import('@/app/products/[slug]/page');
const { default: CheckoutPage } = await import('@/app/checkout/page');
const { addToCartAction } = await import('@/app/actions/cart');
const { placeOrderAction } = await import('@/app/actions/checkout');

const PERSONAL = {
  name: 'Pessoa Ficticia Teste',
  address: 'Rua Imaginaria Exemplo, 100',
  city: 'Cidade Demo Ficticia',
};

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

/** Paths of the TrackPageView elements found in a rendered tree. */
function pageViewPaths(node: ReactNode): string[] {
  if (!isValidElement<{ children?: ReactNode; path?: string }>(node)) {
    return Array.isArray(node) ? node.flatMap((child: ReactNode) => pageViewPaths(child)) : [];
  }
  const own = node.type === TrackPageView && node.props.path !== undefined ? [node.props.path] : [];
  return [...own, ...pageViewPaths(node.props.children)];
}

async function settle(): Promise<void> {
  await vi.waitFor(() => {
    expect(mocks.tracked.length).toBeGreaterThan(0);
  });
  // Let any further fire-and-forget event land before the assertions.
  await new Promise((resolve) => setTimeout(resolve, 10));
}

/** Runs one visit of every store call site, as the current identity. */
async function visitStore(): Promise<void> {
  const [product] = testCatalog.list();
  if (product === undefined) throw new Error('empty catalog');
  mocks.cart = viewCart([{ productId: product.id, quantity: 1 }], testCatalog.findById);

  TrackPageView({ path: '/' });
  await ProductPage({ params: Promise.resolve({ slug: product.slug }) });
  await addToCartAction({ status: 'idle' }, form({ productId: product.id, quantity: '2' }));
  await CheckoutPage({ searchParams: Promise.resolve(mocks.searchParams) });
  await placeOrderAction(form({ layout: 'one-page', ...PERSONAL, state: 'XX' })).catch(
    (error: unknown) => {
      if (!(error instanceof Redirect)) throw error;
    },
  );
  await settle();
}

beforeEach(() => {
  mocks.tracked.length = 0;
  mocks.draft = undefined;
  mocks.searchParams = {};
});

describe('store events (store-002 T4)', () => {
  it.each([
    ['anonymous', USER],
    ['logged in', ACCOUNT_USER],
  ])(
    '002/AC-10.1: each store event name is sent with the evaluation user id (%s)',
    async (_label, user) => {
      mocks.identity = { user, source: user === USER ? 'anonymous' : 'account' };
      await visitStore();

      expect(mocks.tracked.map((event) => event.name).sort()).toEqual([
        'add_to_cart',
        'checkout_error',
        'checkout_start',
        'page_view',
        'product_view',
      ]);
      for (const event of mocks.tracked) expect(event.userId).toBe(user.id);
    },
  );

  it('002/AC-10.1: event properties pass eventPropertiesSchema and carry no personal data', async () => {
    mocks.identity = { user: USER, source: 'anonymous' };
    await visitStore();

    for (const event of mocks.tracked) {
      expect(eventPropertiesSchema.safeParse(event.properties).success).toBe(true);
    }
    const everything = JSON.stringify(mocks.tracked);
    for (const value of Object.values(PERSONAL)) expect(everything).not.toContain(value);
  });

  it('002/AC-10.1: checkout_start is tracked only on the first render of the checkout', async () => {
    mocks.identity = { user: USER, source: 'anonymous' };
    const [product] = testCatalog.list();
    if (product === undefined) throw new Error('empty catalog');
    mocks.cart = viewCart([{ productId: product.id, quantity: 1 }], testCatalog.findById);

    mocks.searchParams = { step: '2' };
    await CheckoutPage({ searchParams: Promise.resolve(mocks.searchParams) });
    mocks.searchParams = {};
    mocks.draft = JSON.stringify({ layout: 'one-page', contact: { ...PERSONAL, state: 'SP' } });
    await CheckoutPage({ searchParams: Promise.resolve(mocks.searchParams) });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mocks.tracked.filter((event) => event.name === 'checkout_start')).toEqual([]);
  });

  it('002/AC-10.1: the product and checkout pages render TrackPageView with their route', async () => {
    mocks.identity = { user: USER, source: 'anonymous' };
    const [product] = testCatalog.list();
    if (product === undefined) throw new Error('empty catalog');
    mocks.cart = viewCart([{ productId: product.id, quantity: 1 }], testCatalog.findById);

    expect(
      pageViewPaths(await ProductPage({ params: Promise.resolve({ slug: product.slug }) })),
    ).toEqual([`/products/${product.slug}`]);
    expect(pageViewPaths(await CheckoutPage({ searchParams: Promise.resolve({}) }))).toEqual([
      '/checkout',
    ]);
  });

  it('page_view path drops the query string', async () => {
    mocks.identity = { user: USER, source: 'anonymous' };
    expect(pagePath('/?category=roupas')).toBe('/');
    expect(pagePath('/checkout?step=2&error=1#top')).toBe('/checkout');
    expect(pagePath('/cart')).toBe('/cart');

    TrackPageView({ path: '/checkout?step=2&name=Fulano' });
    await settle();
    expect(mocks.tracked).toEqual([
      { name: 'page_view', userId: USER.id, properties: { path: '/checkout' } },
    ]);
  });
});
