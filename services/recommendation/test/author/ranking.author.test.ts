import { describe, expect, it } from 'vitest';

import { rankCandidates, type RankCandidate } from '../../src/ranking.js';

// Runs with `pnpm --filter @lever/recommendation test:author` once the author writes ranking.ts.

const candidates: RankCandidate[] = Array.from({ length: 200 }, (_, index) => ({
  productId: `prd-${String(index + 1).padStart(4, '0')}`,
  distance: index / 200,
  features: { price: index },
}));

/** Ranker double: the score falls with the candidate's position in the batch. */
const scoreBatch = (rows: Float32Array[]): Promise<Float32Array> =>
  Promise.resolve(Float32Array.from(rows, (_, index) => 1 - index / rows.length));

describe('rankCandidates', () => {
  it('003/AC-5.2: rankCandidates excludes products purchased in the last 30 days', async () => {
    const purchased = new Set(['prd-0001', 'prd-0002', 'prd-0003']);
    const ranked = await rankCandidates({
      userFeatures: {},
      candidates,
      purchasedProductIds: purchased,
      limit: 20,
      scoreBatch,
    });
    expect(ranked.some((item) => purchased.has(item.productId))).toBe(false);
  });

  it('003/AC-5.2: rankCandidates returns at most limit items ordered by score', async () => {
    const ranked = await rankCandidates({
      userFeatures: {},
      candidates,
      purchasedProductIds: new Set(),
      limit: 8,
      scoreBatch,
    });
    expect(ranked.length).toBeLessThanOrEqual(8);
    const scores = ranked.map((item) => item.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });
});
