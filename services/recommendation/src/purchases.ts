import { storeOrders, type Database } from '@lever/db';
import { and, eq, gte } from 'drizzle-orm';
import { z } from 'zod';

/** Products a user bought since `since` (AC-5.2). */
export type PurchaseLookup = (userId: string, since: Date) => Promise<Set<string>>;

/** The part of `store_orders.items` the exclusion needs. */
const orderItemsSchema = z.array(z.object({ productId: z.string().min(1) }));

/**
 * Reads the demo store's orders (plan D2). `store_orders` has no project nor environment, so the
 * exclusion is not scoped by environment yet: a debt for a future spec.
 */
export function createDbPurchases(db: Database): PurchaseLookup {
  return async (userId, since) => {
    const rows = await db
      .select({ items: storeOrders.items })
      .from(storeOrders)
      .where(and(eq(storeOrders.userId, userId), gte(storeOrders.placedAt, since)));
    const purchased = new Set<string>();
    for (const row of rows) {
      for (const item of orderItemsSchema.parse(row.items)) purchased.add(item.productId);
    }
    return purchased;
  };
}
