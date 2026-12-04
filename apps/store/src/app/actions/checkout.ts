'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { trackEvent } from '@/lever/events';
import { checkoutLayoutSchema } from '@/lever/keys';
import { readCartView } from '@/server/cart-cookie';
import {
  contactSchema,
  deliverySchema,
  mergeDraft,
  parseCheckoutDraft,
  type CheckoutDraft,
} from '@/server/checkout';
import { getIdentity } from '@/server/context';
import { COOKIES, cookieOptions } from '@/server/cookies';
import { storeDb } from '@/server/db';
import { logger } from '@/server/logger';
import { storeMetrics } from '@/server/metrics';
import { placeOrder } from '@/server/place-order';

function fields(formData: FormData): Record<string, unknown> {
  return Object.fromEntries(formData.entries());
}

async function readDraft(): Promise<CheckoutDraft | undefined> {
  return parseCheckoutDraft((await cookies()).get(COOKIES.checkout)?.value);
}

async function writeDraft(draft: CheckoutDraft): Promise<void> {
  (await cookies()).set(COOKIES.checkout, JSON.stringify(draft), cookieOptions('checkout'));
}

/** Multi-step, step 1: name and fictitious address. */
export async function saveContactAction(formData: FormData): Promise<void> {
  const input = fields(formData);
  await writeDraft(mergeDraft(await readDraft(), 'multi-step', input));
  const valid = contactSchema.safeParse(input).success;
  if (!valid) trackEvent('checkout_error', { layout: 'multi-step', reason: 'invalid_form' });
  redirect(valid ? '/checkout?step=2' : '/checkout?step=1&error=1');
}

/** Multi-step, step 2: shipping and fictitious payment. */
export async function saveDeliveryAction(formData: FormData): Promise<void> {
  const input = fields(formData);
  await writeDraft(mergeDraft(await readDraft(), 'multi-step', input));
  const valid = deliverySchema.safeParse(input).success;
  if (!valid) trackEvent('checkout_error', { layout: 'multi-step', reason: 'invalid_form' });
  redirect(valid ? '/checkout?step=3' : '/checkout?step=2&error=1');
}

/**
 * Places the fictitious order: from the form in the one-page layout, from the saved steps
 * in the multi-step one. The order is written to `store_orders` before anything else changes
 * (store-002 D5); name and address go only there, never to events or logs.
 */
export async function placeOrderAction(formData: FormData): Promise<void> {
  const input = fields(formData);
  const layout = checkoutLayoutSchema.catch('one-page').parse(input.layout);
  const cart = await readCartView();
  if (cart.lines.length === 0) redirect('/cart');

  const draft = mergeDraft(await readDraft(), layout, layout === 'one-page' ? input : {});
  if (draft.contact === undefined || draft.delivery === undefined) {
    await writeDraft(draft);
    trackEvent('checkout_error', { layout, reason: 'invalid_form' });
    redirect(layout === 'one-page' ? '/checkout?error=1' : '/checkout');
  }

  const identity = await getIdentity();
  const result = await placeOrder(
    {
      getDb: storeDb,
      track: trackEvent,
      cookies: await cookies(),
      logger,
      orderOutcome: (outcome) => {
        storeMetrics().orderOutcome(outcome);
      },
    },
    { cart, contact: draft.contact, delivery: draft.delivery, layout, userId: identity.user.id },
  );
  if (result.status === 'placed') redirect('/checkout/confirmation');
  // Keep what was typed (the draft is not the cart); the cart cookie stays as it was.
  await writeDraft(draft);
  redirect('/checkout?error=persist');
}
