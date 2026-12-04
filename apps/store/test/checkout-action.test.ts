import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findProductById, listProducts } from '@/catalog/catalog';
import { viewCart } from '@/server/cart';

import { USER } from './helpers';

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect:${to}`);
  }
}

const mocks = vi.hoisted(() => ({
  tracked: [] as { name: string; properties: Record<string, unknown> }[],
  cookieWrites: [] as string[],
  cart: { lines: [] as unknown[], itemCount: 0, totalCents: 0 },
  storeDb: vi.fn(),
  lines: [] as Record<string, unknown>[],
}));

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: () => undefined,
      set: (name: string) => mocks.cookieWrites.push(`set:${name}`),
      delete: (name: string) => mocks.cookieWrites.push(`delete:${name}`),
    }),
}));
vi.mock('@/lever/events', () => ({
  trackEvent: (name: string, properties: Record<string, unknown>) => {
    mocks.tracked.push({ name, properties });
  },
}));
vi.mock('@/server/cart-cookie', () => ({ readCartView: () => Promise.resolve(mocks.cart) }));
vi.mock('@/server/context', () => ({
  getIdentity: () => Promise.resolve({ user: USER, source: 'anonymous' }),
}));
vi.mock('@/server/db', () => ({ storeDb: mocks.storeDb }));
vi.mock('@/server/logger', async () => {
  const { pino } = await import('pino');
  return {
    logger: pino(
      { level: 'debug' },
      { write: (line: string) => mocks.lines.push(JSON.parse(line) as Record<string, unknown>) },
    ),
  };
});

const { placeOrderAction } = await import('@/app/actions/checkout');

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function redirectOf(action: Promise<void>): Promise<string> {
  try {
    await action;
  } catch (error) {
    if (error instanceof Redirect) return error.to;
    throw error;
  }
  throw new Error('the action did not redirect');
}

const VALID = {
  layout: 'one-page',
  name: 'Pessoa Ficticia Teste',
  address: 'Rua Imaginaria Exemplo, 100',
  city: 'Cidade Demo Ficticia',
  state: 'SP',
  shipping: 'standard',
  payment: 'pix',
};

beforeEach(() => {
  mocks.tracked.length = 0;
  mocks.cookieWrites.length = 0;
  mocks.lines.length = 0;
  mocks.storeDb.mockReset();
  const [product] = listProducts();
  if (product === undefined) throw new Error('empty catalog');
  mocks.cart = viewCart([{ productId: product.id, quantity: 1 }], findProductById);
});

describe('placeOrderAction (store-002 T3)', () => {
  it('002/AC-10.1: an invalid form tracks checkout_error with layout and reason', async () => {
    const to = await redirectOf(placeOrderAction(form({ ...VALID, state: 'XX' })));
    expect(to).toBe('/checkout?error=1');
    expect(mocks.tracked).toEqual([
      { name: 'checkout_error', properties: { layout: 'one-page', reason: 'invalid_form' } },
    ]);
  });

  it('002/AC-10.2: a missing DATABASE_URL redirects with error=persist and tracks checkout_error', async () => {
    mocks.storeDb.mockImplementation(() => {
      throw new Error('DATABASE_URL is required to place an order');
    });
    const to = await redirectOf(placeOrderAction(form(VALID)));
    expect(to).toBe('/checkout?error=persist');
    expect(mocks.tracked).toEqual([
      { name: 'checkout_error', properties: { layout: 'one-page', reason: 'persist_failed' } },
    ]);
    // The draft is saved so the typed data is kept; the cart cookie is not touched.
    expect(mocks.cookieWrites).toEqual(['set:lever_checkout']);
    expect(mocks.lines.some((line) => line.msg === 'order could not be stored')).toBe(true);
    expect(JSON.stringify(mocks.lines)).not.toContain(VALID.name);
  });
});
