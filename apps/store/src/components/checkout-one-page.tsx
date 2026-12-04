import { placeOrderAction } from '@/app/actions/checkout';
import type { CheckoutDraft } from '@/server/checkout';

import { ContactFields, DeliveryFields, FormError, PersistError } from './checkout-fields';
import { Button } from './ui';

/** Variant `one-page` (control) of `checkout-layout`: everything in one form (AC-8.3). */
export function CheckoutOnePage({
  draft,
  error,
  persistError = false,
}: {
  draft: CheckoutDraft | undefined;
  error: boolean;
  persistError?: boolean;
}) {
  return (
    <form action={placeOrderAction} className="flex flex-col gap-6">
      <input type="hidden" name="layout" value="one-page" />
      <FormError show={error} />
      <PersistError show={persistError} />
      <ContactFields defaults={draft?.contact} />
      <DeliveryFields defaults={draft?.delivery} />
      <Button type="submit" className="w-fit">
        Confirmar pedido
      </Button>
    </form>
  );
}
