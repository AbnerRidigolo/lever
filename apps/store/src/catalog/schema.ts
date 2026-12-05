import {
  PRODUCT_CATEGORIES,
  productCategorySchema,
  productIdSchema as sharedProductIdSchema,
} from '@lever/schemas';
import type { Product as CatalogRow } from '@lever/schemas';
import type { z } from 'zod';

import { productSlug } from './slug';

// The store's view of a catalog product. The source of truth is the `products` table and its
// contract in @lever/schemas (003, FR-001); this module maps it to what the pages render.

export const CATEGORIES = PRODUCT_CATEGORIES;
export const categorySchema = productCategorySchema;
export type Category = z.infer<typeof categorySchema>;

export const CATEGORY_LABELS: Record<Category, string> = {
  casa: 'Casa',
  cozinha: 'Cozinha',
  escritorio: 'Escritório',
  lazer: 'Lazer',
};

export const productIdSchema = sharedProductIdSchema;

export interface Product {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: Category;
  priceCents: number;
  illustration: CatalogRow['display'];
}

/** Maps a validated catalog row to the store product, with the derived slug (D1). */
export function toStoreProduct(row: CatalogRow): Product {
  return {
    id: row.productId,
    slug: productSlug(row.name, row.productId),
    name: row.name,
    description: row.description,
    category: row.category,
    priceCents: row.priceCents,
    illustration: row.display,
  };
}
