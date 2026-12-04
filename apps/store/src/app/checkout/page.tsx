import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { CheckoutMultiStep } from '@/components/checkout-multi-step';
import { CheckoutOnePage } from '@/components/checkout-one-page';
import { OrderSummary } from '@/components/order-summary';
import { TrackPageView } from '@/components/track-page-view';
import { Badge, PageTitle } from '@/components/ui';
import { getCheckoutLayout } from '@/lever';
import { trackEvent } from '@/lever/events';
import { readCartView } from '@/server/cart-cookie';
import { parseCheckoutDraft, resolveStep } from '@/server/checkout';
import { COOKIES } from '@/server/cookies';

// The variant is decided here, on the server, before rendering: only the layout of the
// user's variant reaches the browser (AC-8.3, AC-8.5, store plan D6).
export const dynamic = 'force-dynamic';

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cart = await readCartView();
  if (cart.lines.length === 0) redirect('/cart');

  const params = await searchParams;
  const layout = await getCheckoutLayout();
  const draft = parseCheckoutDraft((await cookies()).get(COOKIES.checkout)?.value);
  const error = params.error === '1';
  const persistError = params.error === 'persist';
  // First render of the checkout: nothing typed yet (no saved draft) and no step or error in
  // the URL. A reload before the first save counts again; that is accepted for a funnel event.
  if (draft === undefined && params.step === undefined && params.error === undefined) {
    trackEvent('checkout_start', { layout });
  }

  return (
    <div data-checkout-layout={layout} className="flex flex-col gap-6">
      <TrackPageView path="/checkout" />
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle>Finalizar compra</PageTitle>
        <Badge tone="amber">
          checkout-layout: <span data-testid="checkout-variant">{layout}</span>
        </Badge>
      </div>
      <div className="grid gap-8 md:grid-cols-[1fr_20rem]">
        {layout === 'one-page' ? (
          <CheckoutOnePage draft={draft} error={error} persistError={persistError} />
        ) : (
          <CheckoutMultiStep
            step={resolveStep(params.step, draft)}
            draft={draft}
            error={error}
            persistError={persistError}
          />
        )}
        <OrderSummary cart={cart} />
      </div>
    </div>
  );
}
