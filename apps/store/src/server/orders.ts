import { etlOrderSchema, type EtlOrder } from '@lever/schemas';
import { storeOrders, type Database } from '@lever/db';
import { z } from 'zod';

import { contactSchema, newOrderNumber, type Contact, type LastOrder } from './checkout';
import type { CartView } from './cart';

export interface PersistOrderInput {
  order: LastOrder;
  cart: CartView;
  contact: Contact;
  userId: string;
  placedAt: Date;
}

/**
 * Builds the row the ETL reads from `store_orders` and validates it with `etlOrderSchema`
 * (store-002, D4), so an order the ETL would reject is never written. `totalCents` includes
 * the shipping. The customer data stays in this row and goes nowhere else.
 */
export function toEtlOrder(input: PersistOrderInput): EtlOrder {
  const contact = contactSchema.parse(input.contact);
  return etlOrderSchema.parse({
    orderId: input.order.number,
    userId: input.userId,
    placedAt: input.placedAt.toISOString(),
    items: input.cart.lines.map((line) => ({
      productId: line.product.id,
      quantity: line.quantity,
      unitPriceCents: line.product.priceCents,
    })),
    totalCents: input.order.totalCents,
    customer: {
      name: contact.name,
      address: { street: contact.address, city: contact.city, state: contact.state },
    },
  });
}

const UNIQUE_VIOLATION = '23505';

const uniqueViolationSchema = z.object({
  code: z.literal(UNIQUE_VIOLATION),
  constraint_name: z.literal('store_orders_order_id_unique'),
});

/** Drizzle wraps the driver error: look for the Postgres one along the `cause` chain. */
function isOrderIdCollision(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (uniqueViolationSchema.safeParse(current).success) return true;
    current = current.cause;
  }
  return false;
}

async function insertRow(db: Database, row: EtlOrder): Promise<void> {
  await db.insert(storeOrders).values({
    orderId: row.orderId,
    userId: row.userId,
    items: row.items,
    totalCents: row.totalCents,
    customerName: row.customer.name,
    address: row.customer.address,
    placedAt: new Date(row.placedAt),
    // `status` keeps its default, `pending_etl`.
  });
}

/**
 * Writes the completed order to `store_orders`. A repeated order number (a collision of the
 * random number) is retried once with a new one; any other failure, or a second collision,
 * throws. Returns the number that was stored.
 */
export async function persistOrder(
  db: Database,
  input: PersistOrderInput,
  newNumber: () => string = newOrderNumber,
): Promise<{ orderId: string }> {
  const first = toEtlOrder(input);
  try {
    await insertRow(db, first);
    return { orderId: first.orderId };
  } catch (error) {
    if (!isOrderIdCollision(error)) throw error;
  }
  const retry = toEtlOrder({ ...input, order: { ...input.order, number: newNumber() } });
  await insertRow(db, retry);
  return { orderId: retry.orderId };
}
