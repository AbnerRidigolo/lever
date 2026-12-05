import { products } from '@lever/db';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { computePopularity } from '../../src/popularity.js';
import { seededEnvironment, useTestDb } from '../helpers.js';

// Runs with `pnpm --filter @lever/recommendation test:author` once the author writes popularity.ts.

const db = useTestDb();

describe('computePopularity', () => {
  it('003/AC-5.3: popularity returns active products of the environment', async () => {
    const { environmentId, projectId } = await seededEnvironment(db, 'development');
    const active = await db
      .select({ productId: products.productId })
      .from(products)
      .where(and(eq(products.projectId, projectId), eq(products.active, true)));
    const activeIds = new Set(active.map((row) => row.productId));

    const list = await computePopularity({ environmentId, now: new Date(), db, limit: 8 });
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(8);
    for (const item of list) expect(activeIds.has(item.productId)).toBe(true);
  });
});
