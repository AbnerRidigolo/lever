import { describe, expect, it } from 'vitest';

import { bernoulli, createRng, deriveSeed, lognormal, standardNormal } from '../src/random.js';

describe('random sources', () => {
  it('002/AC-9.1: the same seed produces the same sequence', () => {
    const a = createRng(7);
    const b = createRng(7);
    const c = createRng(8);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(first);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('derives distinct per-user seeds from the scenario seed', () => {
    const seeds = new Set(Array.from({ length: 10_000 }, (_, index) => deriveSeed(1, index)));
    expect(seeds.size).toBe(10_000);
    expect(deriveSeed(1, 5)).toBe(deriveSeed(1, 5));
  });

  it('bernoulli handles the edges and the rate', () => {
    const rng = createRng(1);
    expect(bernoulli(rng, 0)).toBe(false);
    expect(bernoulli(rng, 1)).toBe(true);
    let hits = 0;
    for (let i = 0; i < 100_000; i++) if (bernoulli(rng, 0.3)) hits += 1;
    // 4 standard errors of a proportion of 0.3 over 100,000 draws: 0.0058.
    expect(Math.abs(hits / 100_000 - 0.3)).toBeLessThan(0.006);
  });

  it('standard normal has mean 0 and variance 1', () => {
    const rng = createRng(2);
    const n = 100_000;
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const z = standardNormal(rng);
      sum += z;
      sumSq += z * z;
    }
    expect(Math.abs(sum / n)).toBeLessThan(0.013);
    expect(Math.abs(sumSq / n - 1)).toBeLessThan(0.018);
  });

  it('lognormal has the requested mean', () => {
    const rng = createRng(3);
    const n = 100_000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += lognormal(standardNormal(rng), 1000, 0.5);
    // sd = 1000 * sqrt(e^0.25 - 1) = 533; 4 standard errors over 100,000 draws: 6.7.
    expect(Math.abs(sum / n - 1000)).toBeLessThan(7);
  });
});
