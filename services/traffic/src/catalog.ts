import { apiKeys, createDb, environments, hashApiKey, products } from '@lever/db';
import { productSchema, type Product } from '@lever/schemas';
import { and, asc, eq, isNull } from 'drizzle-orm';

import type { PriceRange } from './preference.js';

/** The project's active catalog, frozen in memory for a run (003, plan-traffic D1). */
export interface Catalog {
  /** Ordered by `productId`, so draws do not depend on the database's row order. */
  products: readonly Product[];
  byId: ReadonlyMap<string, Product>;
  priceRange: PriceRange;
}

export class CatalogError extends Error {
  override readonly name = 'CatalogError';
}

/**
 * Reads the active products of the project that owns `apiKey` from Postgres, the single source of
 * the catalog (FR-001). Every row is validated with `productSchema`; one query per run.
 */
export async function loadCatalog(databaseUrl: string, apiKey: string): Promise<Catalog> {
  const { db, close } = createDb(databaseUrl, { maxConnections: 1 });
  try {
    const [owner] = await db
      .select({ projectId: environments.projectId })
      .from(apiKeys)
      .innerJoin(environments, eq(environments.id, apiKeys.environmentId))
      .where(and(eq(apiKeys.keyHash, hashApiKey(apiKey)), isNull(apiKeys.revokedAt)));
    if (owner === undefined) throw new CatalogError('LEVER_API_KEY does not match an active key');

    const rows = await db
      .select({
        productId: products.productId,
        name: products.name,
        description: products.description,
        category: products.category,
        priceCents: products.priceCents,
        active: products.active,
        display: products.display,
      })
      .from(products)
      .where(and(eq(products.projectId, owner.projectId), eq(products.active, true)))
      .orderBy(asc(products.productId));
    const list = rows.map((row) => productSchema.parse(row));
    if (list.length === 0) throw new CatalogError('the project has no active products');
    let minCents = Infinity;
    let maxCents = 0;
    for (const product of list) {
      minCents = Math.min(minCents, product.priceCents);
      maxCents = Math.max(maxCents, product.priceCents);
    }
    return {
      products: list,
      byId: new Map(list.map((product) => [product.productId, product])),
      priceRange: { minCents, maxCents },
    };
  } finally {
    await close();
  }
}
