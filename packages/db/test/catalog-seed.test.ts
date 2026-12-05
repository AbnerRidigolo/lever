import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRODUCT_CATEGORIES, PRODUCT_ID_PATTERN, productSchema } from '@lever/schemas';
import { count, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { products } from '../src/schema/index.js';
import {
  CATALOG_PRODUCTS_PER_CATEGORY,
  CATALOG_SEED,
  generateCatalog,
  SEED_IDS,
  seed,
} from '../src/seed/index.js';
import { useTestDb } from './helpers.js';

const db = useTestDb();

/** Read-only fixture: the catalog the store ships today (plan-base D1). */
const STORE_CATALOG = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../apps/store/src/catalog/products.json',
);

interface StoreProduct {
  id: string;
  name: string;
  description: string;
  category: string;
  priceCents: number;
  illustration: { hue: number; shape: string };
}

beforeAll(async () => {
  await seed(db);
});

describe('catalog generator', () => {
  it('003/AC-1.1: the first 24 products match apps/store/src/catalog/products.json', async () => {
    const store = JSON.parse(await readFile(STORE_CATALOG, 'utf8')) as StoreProduct[];
    expect(store).toHaveLength(24);
    const generated = generateCatalog().slice(0, 24);
    expect(generated).toEqual(
      store.map((product) => ({
        productId: product.id,
        name: product.name,
        description: product.description,
        category: product.category,
        priceCents: product.priceCents,
        active: true,
        display: product.illustration,
      })),
    );
  });

  it('003/AC-1.1: the same seed produces the same catalog', () => {
    expect(generateCatalog(CATALOG_SEED)).toEqual(generateCatalog(CATALOG_SEED));
    expect(generateCatalog(1).slice(24)).not.toEqual(generateCatalog(2).slice(24));
  });

  it('003/AC-1.1: every product passes productSchema and ids follow prd-NNNN', () => {
    const catalog = generateCatalog();
    expect(catalog).toHaveLength(2_000);
    expect(CATALOG_PRODUCTS_PER_CATEGORY).toBe(500);
    for (const product of catalog) {
      expect(productSchema.safeParse(product).success, product.productId).toBe(true);
      expect(product.productId).toMatch(PRODUCT_ID_PATTERN);
    }
    expect(catalog.map((product) => product.productId)).toEqual(
      Array.from({ length: 2_000 }, (_, index) => `prd-${String(index + 1).padStart(4, '0')}`),
    );
    expect(new Set(catalog.map((product) => product.name)).size).toBe(2_000);
    for (const category of PRODUCT_CATEGORIES) {
      expect(catalog.filter((product) => product.category === category)).toHaveLength(500);
    }
  });
});

describe('catalog seed', () => {
  it('003/AC-1.1: the seed loads about 2,000 products into products for the demo project', async () => {
    const [row] = await db
      .select({ n: count() })
      .from(products)
      .where(eq(products.projectId, SEED_IDS.project));
    expect(row?.n).toBe(2_000);

    const [first] = await db.select().from(products).where(eq(products.productId, 'prd-0001'));
    expect(first?.name).toBe(generateCatalog()[0]?.name);
    expect(first?.active).toBe(true);
  });

  it('seeding twice keeps the same product count', async () => {
    await seed(db);
    const [row] = await db
      .select({ n: count() })
      .from(products)
      .where(eq(products.projectId, SEED_IDS.project));
    expect(row?.n).toBe(2_000);
  });
});
