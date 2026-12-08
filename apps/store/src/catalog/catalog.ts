import { products, projects, type Database } from '@lever/db';
import { productSchema } from '@lever/schemas';
import { and, asc, eq } from 'drizzle-orm';
import type { Logger } from 'pino';

import { toStoreProduct, type Category, type Product } from './schema';

/** Lookups over one loaded catalog; synchronous, so pure code (the cart) can use them. */
export interface Catalog {
  readonly list: (category?: Category) => readonly Product[];
  readonly findById: (id: string) => Product | undefined;
  readonly findBySlug: (slug: string) => Product | undefined;
}

export function createCatalog(items: readonly Product[]): Catalog {
  const byId = new Map(items.map((product) => [product.id, product]));
  const bySlug = new Map(items.map((product) => [product.slug, product]));
  return {
    list: (category) =>
      category === undefined ? items : items.filter((product) => product.category === category),
    findById: (id) => byId.get(id),
    findBySlug: (slug) => bySlug.get(slug),
  };
}

/**
 * Reads the active products of a project from Postgres (003, FR-001), ordered by productId.
 * A row that breaks the contract is skipped and logged, never rendered.
 */
export async function loadCatalog(
  db: Database,
  projectSlug: string,
  logger?: Logger,
): Promise<Catalog> {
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
    .innerJoin(projects, eq(projects.id, products.projectId))
    .where(and(eq(projects.slug, projectSlug), eq(products.active, true)))
    .orderBy(asc(products.productId));

  const items: Product[] = [];
  for (const row of rows) {
    const parsed = productSchema.safeParse(row);
    if (parsed.success) items.push(toStoreProduct(parsed.data));
    else logger?.warn({ productId: row.productId }, 'invalid catalog product skipped');
  }
  return createCatalog(items);
}
