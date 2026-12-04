import { storeOrders } from '@lever/db';
import { etlOrderSchema } from '@lever/schemas';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { findProductById, listProducts } from '@/catalog/catalog';
import { viewCart } from '@/server/cart';
import { createOrder, type Contact } from '@/server/checkout';
import { persistOrder, toEtlOrder, type PersistOrderInput } from '@/server/orders';

import { USER } from './helpers';
import { startTestDb } from './db';

const contact: Contact = {
  name: 'Pessoa Fictícia',
  address: 'Rua Imaginária, 100',
  city: 'Cidade Demo',
  state: 'SP',
};
const PLACED_AT = new Date('2026-12-01T15:30:00.000Z');

function input(number: string): PersistOrderInput {
  const [first, second] = listProducts();
  if (first === undefined || second === undefined) throw new Error('catalog too small');
  const cart = viewCart(
    [
      { productId: first.id, quantity: 2 },
      { productId: second.id, quantity: 1 },
    ],
    findProductById,
  );
  const order = createOrder({
    cart,
    delivery: { shipping: 'express', payment: 'pix' },
    layout: 'one-page',
    number,
  });
  return { order, cart, contact, userId: USER.id, placedAt: PLACED_AT };
}

const database = startTestDb();

async function rowsOf(orderId: string) {
  return database.db().select().from(storeOrders).where(eq(storeOrders.orderId, orderId));
}

describe('store orders (store-002 T2)', () => {
  it('002/AC-10.2: a completed order is stored with items, total, customer and status pending_etl', async () => {
    const data = input('LV-AAAAAAA2');
    expect(await persistOrder(database.db(), data)).toEqual({ orderId: 'LV-AAAAAAA2' });

    const [row] = await rowsOf('LV-AAAAAAA2');
    expect(row).toMatchObject({
      orderId: 'LV-AAAAAAA2',
      userId: USER.id,
      totalCents: data.order.totalCents,
      customerName: contact.name,
      address: { street: contact.address, city: contact.city, state: 'SP' },
      status: 'pending_etl',
    });
    expect(row?.placedAt.toISOString()).toBe(PLACED_AT.toISOString());
    expect(row?.items).toEqual(
      data.cart.lines.map((line) => ({
        productId: line.product.id,
        quantity: line.quantity,
        unitPriceCents: line.product.priceCents,
      })),
    );
    // The total includes the shipping.
    expect(row?.totalCents).toBe(data.cart.totalCents + 1990);
  });

  it('002/AC-10.2: the stored row passes etlOrderSchema (the ETL can read it)', async () => {
    await persistOrder(database.db(), input('LV-BBBBBBB2'));
    const [row] = await rowsOf('LV-BBBBBBB2');
    if (row === undefined) throw new Error('row not stored');
    const parsed = etlOrderSchema.safeParse({
      orderId: row.orderId,
      userId: row.userId,
      placedAt: row.placedAt.toISOString(),
      items: row.items,
      totalCents: row.totalCents,
      customer: { name: row.customerName, address: row.address },
    });
    expect(parsed.success).toBe(true);
    expect(toEtlOrder(input('LV-BBBBBBB2')).customer.address.state).toBe('SP');
  });

  it('002/AC-10.2: an orderId collision retries once with a new number', async () => {
    await persistOrder(database.db(), input('LV-CCCCCCC2'));
    const stored = await persistOrder(database.db(), input('LV-CCCCCCC2'), () => 'LV-DDDDDDD2');
    expect(stored).toEqual({ orderId: 'LV-DDDDDDD2' });
    expect(await rowsOf('LV-CCCCCCC2')).toHaveLength(1);
    expect(await rowsOf('LV-DDDDDDD2')).toHaveLength(1);

    // A second collision is an error, and nothing else is written.
    await expect(
      persistOrder(database.db(), input('LV-CCCCCCC2'), () => 'LV-DDDDDDD2'),
    ).rejects.toThrow();
  });

  it('an order the ETL would reject is not written', async () => {
    const data = input('LV-EEEEEEE2');
    const bad: PersistOrderInput = { ...data, cart: { ...data.cart, lines: [] } };
    await expect(persistOrder(database.db(), bad)).rejects.toThrow();
    expect(await rowsOf('LV-EEEEEEE2')).toHaveLength(0);
  });
});
