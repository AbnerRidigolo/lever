import { describe, expect, it } from 'vitest';

import * as stats from '../src/index.js';

describe('public API', () => {
  it('exports the names consumed by console and analysis', () => {
    for (const name of [
      'sampleSizePerVariant',
      'compareVariants',
      'srmTest',
      'holmAdjust',
      'cupedTheta',
      'cupedAdjust',
      'proportionsZTest',
      'welchTTest',
      'ratioDeltaTest',
      'StatsInputError',
    ] as const) {
      expect(typeof stats[name]).toBe('function');
    }
  });

  it('StatsInputError carries its code', () => {
    const error = new stats.StatsInputError('zero_variance', 'no variance');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('zero_variance');
  });
});
