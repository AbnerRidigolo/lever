import type { Product as CatalogRow } from '@lever/schemas';

import { createCatalog } from '@/catalog/catalog';
import { toStoreProduct } from '@/catalog/schema';

/** Synthetic catalog rows for unit tests that need products but no database. */
export const CATALOG_ROWS: CatalogRow[] = [
  {
    productId: 'prd-0001',
    name: 'Cesto Cerrado',
    description: 'Cesto da linha Cerrado, ideal para presentear ou usar no dia a dia.',
    category: 'casa',
    priceCents: 12_790,
    active: true,
    display: { hue: 165, shape: 'square' },
  },
  {
    productId: 'prd-0002',
    name: 'Almofada Floresta',
    description: 'Almofada da linha Floresta, feito para durar e combinar com tudo.',
    category: 'casa',
    priceCents: 17_690,
    active: true,
    display: { hue: 93, shape: 'circle' },
  },
  {
    productId: 'prd-0019',
    name: 'Mochila Brisa',
    description: 'Mochila da linha Brisa, leve, prático e fácil de limpar.',
    category: 'lazer',
    priceCents: 9_990,
    active: true,
    display: { hue: 210, shape: 'triangle' },
  },
];

export const testCatalog = createCatalog(CATALOG_ROWS.map(toStoreProduct));
