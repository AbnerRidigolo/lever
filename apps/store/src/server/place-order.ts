import type { EventProperties } from '@lever/schemas';
import type { Database } from '@lever/db';
import type { Logger } from 'pino';

import type { CheckoutLayout } from '@/lever/keys';

import type { CartView } from './cart';
import {
  createOrder,
  newOrderNumber,
  type Contact,
  type Delivery,
  type LastOrder,
} from './checkout';
import { cookieOptions, COOKIES, type StoreCookieOptions } from './cookies';
import { persistOrder } from './orders';

/** The part of the Next.js cookie store the checkout writes to. */
export interface CookieWriter {
  set(name: string, value: string, options: StoreCookieOptions): unknown;
  delete(name: string): unknown;
}

export interface PlaceOrderDeps {
  db: Database;
  /** Queues a business event for the identity of the request. Synchronous, never awaited. */
  track: (name: string, properties: EventProperties) => void;
  cookies: CookieWriter;
  logger: Logger;
  now?: () => Date;
  newNumber?: () => string;
}

export type PlaceOrderResult =
  { status: 'placed'; order: LastOrder } | { status: 'persist_failed' };

/**
 * Only what is safe to log from a failed insert. The message of a Drizzle error carries the
 * query parameters (name and address), so it is never logged.
 */
function safeErrorInfo(error: unknown): { errorName: string; code?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const code: unknown = (current as { code?: unknown }).code;
    if (typeof code === 'string') return { errorName: current.name, code };
    current = current.cause;
  }
  return { errorName: error instanceof Error ? error.name : 'unknown' };
}

/**
 * Completes the checkout in the order of store-002 D5: INSERT into `store_orders`, then the
 * `purchase` event, then the cookies. A failed INSERT tracks `checkout_error` and leaves every
 * cookie as it was, so the cart is kept and no `purchase` exists for an order that does not.
 */
export async function placeOrder(
  deps: PlaceOrderDeps,
  input: {
    cart: CartView;
    contact: Contact;
    delivery: Delivery;
    layout: CheckoutLayout;
    userId: string;
  },
): Promise<PlaceOrderResult> {
  const newNumber = deps.newNumber ?? newOrderNumber;
  const drafted = createOrder({
    cart: input.cart,
    delivery: input.delivery,
    layout: input.layout,
    number: newNumber(),
  });

  let order: LastOrder;
  try {
    const { orderId } = await persistOrder(
      deps.db,
      {
        order: drafted,
        cart: input.cart,
        contact: input.contact,
        userId: input.userId,
        placedAt: (deps.now ?? (() => new Date()))(),
      },
      newNumber,
    );
    // A collision of the random number is retried with a new one: use the stored number.
    order = orderId === drafted.number ? drafted : { ...drafted, number: orderId };
  } catch (error) {
    deps.logger.error(
      { orderNumber: drafted.number, layout: input.layout, ...safeErrorInfo(error) },
      'order could not be stored',
    );
    deps.track('checkout_error', { layout: input.layout, reason: 'persist_failed' });
    return { status: 'persist_failed' };
  }

  deps.track('purchase', {
    orderId: order.number,
    revenueCents: order.totalCents,
    itemCount: order.itemCount,
    layout: order.layout,
  });
  deps.cookies.set(COOKIES.lastOrder, JSON.stringify(order), cookieOptions('lastOrder'));
  deps.cookies.delete(COOKIES.cart);
  deps.cookies.delete(COOKIES.checkout);
  deps.logger.info(
    {
      orderNumber: order.number,
      itemCount: order.itemCount,
      totalCents: order.totalCents,
      layout: order.layout,
    },
    'order completed',
  );
  return { status: 'placed', order };
}
