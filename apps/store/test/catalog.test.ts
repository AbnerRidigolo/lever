import { products, projects, seed } from '@lever/db';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { createCatalog, loadCatalog } from '@/catalog/catalog';
import { productSlug, slugify } from '@/catalog/slug';

import { CATALOG_ROWS, testCatalog } from './catalog-fixture';
import { captureLogger } from './helpers';
import { startTestDb } from './db';

const database = startTestDb();
const DEMO = 'demo-store';

describe('catalog read from the products table', () => {
  beforeAll(async () => {
    await seed(database.db());
  }, 120_000);

  it('003/FR-001: the store lists the seeded products of the demo project', async () => {
    const catalog = await loadCatalog(database.db(), DEMO);
    const all = catalog.list();
    expect(all.length).toBeGreaterThanOrEqual(2_000);
    // The first 24 are the original store catalog, in productId order.
    expect(all[0]).toMatchObject({ id: 'prd-0001', name: 'Cesto Cerrado', category: 'casa' });
    expect(all.map((p) => p.id)).toEqual([...all.map((p) => p.id)].sort());
    expect(new Set(all.map((p) => p.category))).toEqual(
      new Set(['casa', 'cozinha', 'escritorio', 'lazer']),
    );
    expect(catalog.list('lazer').every((p) => p.category === 'lazer')).toBe(true);
    expect((await loadCatalog(database.db(), 'no-such-project')).list()).toEqual([]);
  });

  it('003/FR-001: inactive products are not listed', async () => {
    const db = database.db();
    const [project] = await db.select().from(projects).where(eq(projects.slug, DEMO));
    if (project === undefined) throw new Error('seed project missing');
    await db.update(products).set({ active: false }).where(eq(products.productId, 'prd-0002'));
    try {
      const catalog = await loadCatalog(db, DEMO);
      expect(catalog.findById('prd-0002')).toBeUndefined();
      expect(catalog.findById('prd-0001')).toBeDefined();
    } finally {
      await db.update(products).set({ active: true }).where(eq(products.productId, 'prd-0002'));
    }
  });

  it('003/FR-001: a row that breaks the product contract is skipped and logged', async () => {
    const db = database.db();
    await db.update(products).set({ category: 'jardim' }).where(eq(products.productId, 'prd-0003'));
    try {
      const { logger, lines } = captureLogger();
      const catalog = await loadCatalog(db, DEMO, logger);
      expect(catalog.findById('prd-0003')).toBeUndefined();
      expect(lines.some((l) => l.productId === 'prd-0003')).toBe(true);
    } finally {
      await db.update(products).set({ category: 'casa' }).where(eq(products.productId, 'prd-0003'));
    }
  });

  it('003/D1: slugs are unique and resolve back to the product', async () => {
    const catalog = await loadCatalog(database.db(), DEMO);
    const all = catalog.list();
    expect(new Set(all.map((p) => p.slug)).size).toBe(all.length);
    for (const product of all) expect(catalog.findBySlug(product.slug)).toBe(product);
    expect(catalog.findById('prd-0001')?.slug).toBe('cesto-cerrado-0001');
    expect(catalog.findBySlug('cesto-cerrado')).toBeUndefined();
  });
});

describe('catalog lookups and slugs', () => {
  it('finds products by id, slug and category', () => {
    const [first] = testCatalog.list();
    if (first === undefined) throw new Error('empty catalog');
    expect(testCatalog.findById(first.id)).toBe(first);
    expect(testCatalog.findBySlug(first.slug)).toBe(first);
    expect(testCatalog.list('lazer').map((p) => p.id)).toEqual(['prd-0019']);
    expect(testCatalog.findBySlug('does-not-exist')).toBeUndefined();
    expect(createCatalog([]).list()).toEqual([]);
    expect(CATALOG_ROWS).toHaveLength(3);
  });

  it('slugifies accented names and appends the product number', () => {
    expect(slugify('Luminária Maré')).toBe('luminaria-mare');
    expect(slugify('Porta-lápis Ipê')).toBe('porta-lapis-ipe');
    expect(productSlug('Luminária Aurora', 'prd-0007')).toBe('luminaria-aurora-0007');
    expect(productSlug('!!!', 'prd-0042')).toBe('0042');
  });
});
