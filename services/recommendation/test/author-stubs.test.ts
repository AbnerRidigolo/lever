import type { Database } from '@lever/db';
import { describe, expect, it } from 'vitest';

import { computePopularity } from '../src/popularity.js';
import { rankCandidates } from '../src/ranking.js';

describe('author stubs (spec 003, section 8.1)', () => {
  it('003/NFR-007: ranking and popularity throw not implemented: reserved for author', () => {
    expect(() =>
      rankCandidates({
        userFeatures: {},
        candidates: [],
        purchasedProductIds: new Set(),
        limit: 8,
        scoreBatch: () => Promise.resolve(new Float32Array()),
      }),
    ).toThrow('not implemented: reserved for author');
    expect(() =>
      computePopularity({ environmentId: 'env', now: new Date(), db: {} as Database, limit: 8 }),
    ).toThrow('not implemented: reserved for author');
  });
});
