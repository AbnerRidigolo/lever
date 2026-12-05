import { purchasePropertiesSchema, type EventProperties } from '@lever/schemas';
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
import { safeErrorInfo } from './error-info';
import { persistOrder } from './orders';

/** The part of the Next.js cookie store the checkout writes to. */
export interface CookieWriter {
  set(name: string, value: string, options: StoreCookieOptions): unknown;
  delete(name: string): unknown;
}

export interface PlaceOrderDeps {
  /** Resolved inside the checkout, so a missing DATABASE_URL is a persist failure. */
  getDb: () => Database;
  /** Queues a business event for the identity of the request. Synchronous, never awaited. */
  track: (name: string, properties: EventProperties) => void;
  cookies: CookieWriter;
  logger: Logger;
  /** Counts the outcome of the INSERT (metric `lever_store_orders_total`). */
  orderOutcome?: (outcome: 'persisted' | 'failed') => void;
  now?: () => Date;
  newNumber?: () => string;
}

export type PlaceOrderResult =
  { status: 'placed'; order: LastOrder } | { status: 'persist_failed' };

/**
 * Completes the checkout in the order of store-002 D5: INSERT into `store_orders`, then the
 * `purchase` event, then the cookies. A failed INSERT tracks `checkout_error` and leaves every
 * cookie as it was, so the cart is kept and no `purchase` exists for an order that does not.
 * `track` is called right after the INSERT, but `trackEvent` resolves the identity before it
 * enqueues, so the SDK may enqueue after the cookies are set; the invariant (no `purchase`
 * without a stored order) holds either way.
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
      deps.getDb(),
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
    deps.orderOutcome?.('failed');
    deps.track('checkout_error', { layout: input.layout, reason: 'persist_failed' });
    return { status: 'persist_failed' };
  }

  deps.orderOutcome?.('persisted');
  deps.track('purchase', purchaseProperties(order, input.cart));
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

/**
 * Properties of `purchase`: the order totals plus the distinct products of the order, in cart
 * order (003/Q10, store-003 D6), so the recommendation gold can tell what was bought.
 */
export function purchaseProperties(order: LastOrder, cart: CartView): EventProperties {
  const productIds = [...new Set(cart.lines.map((line) => line.product.id))];
  const { productIds: ids, ...totals } = purchasePropertiesSchema.parse({
    orderId: order.number,
    revenueCents: order.totalCents,
    itemCount: order.itemCount,
    layout: order.layout,
    ...(productIds.length === 0 ? {} : { productIds }),
  });
  return ids === undefined ? totals : { ...totals, productIds: ids };
}
