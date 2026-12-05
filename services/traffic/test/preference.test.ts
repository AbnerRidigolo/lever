import { PRODUCT_CATEGORIES, type ProductCategory } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import {
  affinity,
  clickProbability,
  drawPreference,
  expectedCtr,
  pickByAffinity,
  positionBias,
  purchaseProbability,
  type CatalogProduct,
  type LatentPreference,
} from '../src/preference.js';
import { createRng, gamma } from '../src/random.js';
import { parseScenario, type RecoScenario } from '../src/scenario.js';
import { recoScenarioInput } from './fixtures.js';

const parsed = parseScenario(recoScenarioInput());
if (parsed.experimentKey !== 'reco-model') throw new Error('fixture is not reco-model');
const reco: RecoScenario['recommendation'] = parsed.recommendation;
const range = { minCents: 1_000, maxCents: 100_000 };

function product(n: number, category: ProductCategory, priceCents: number): CatalogProduct {
  return { productId: `prd-${String(n).padStart(4, '0')}`, category, priceCents };
}

const catalog: CatalogProduct[] = Array.from({ length: 400 }, (_, i) =>
  product(i + 1, PRODUCT_CATEGORIES[i % 4] ?? 'casa', 1_000 + ((i * 7919) % 99_000)),
);

describe('random.gamma', () => {
  it('draws positive values with mean close to the shape', () => {
    const rng = createRng(1);
    for (const shape of [0.3, 1, 4]) {
      let sum = 0;
      for (let i = 0; i < 20_000; i++) {
        const value = gamma(rng, shape);
        expect(value).toBeGreaterThan(0);
        sum += value;
      }
      expect(sum / 20_000).toBeCloseTo(shape, 1);
    }
  });
});

describe('latent preference', () => {
  it('003/AC-7.1: users get a latent preference over category and price range', () => {
    const preference = drawPreference(createRng(3), reco.preference, range);
    const weights = PRODUCT_CATEGORIES.map((c) => preference.categoryWeights[c]);
    expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    for (const w of weights) expect(w).toBeGreaterThanOrEqual(0);
    expect(preference.priceCenterCents).toBeGreaterThanOrEqual(range.minCents);
    expect(preference.priceCenterCents).toBeLessThanOrEqual(range.maxCents);
    expect(preference.priceSigma).toBe(reco.preference.priceSigma);
    // A low alpha concentrates users: on average the top category dominates.
    let top = 0;
    const rng = createRng(4);
    for (let i = 0; i < 2_000; i++) {
      const p = drawPreference(rng, reco.preference, range);
      top += Math.max(...PRODUCT_CATEGORIES.map((c) => p.categoryWeights[c]));
    }
    expect(top / 2_000).toBeGreaterThan(0.6);
  });

  it('003/AC-7.1: affinity combines category weight and price closeness in [0, 1]', () => {
    const preference: LatentPreference = {
      categoryWeights: { casa: 1, cozinha: 0, escritorio: 0, lazer: 0 },
      priceCenterCents: 10_000,
      priceSigma: 0.5,
    };
    expect(affinity(preference, product(1, 'casa', 10_000), reco.preference)).toBeCloseTo(1);
    expect(affinity(preference, product(2, 'lazer', 10_000), reco.preference)).toBeCloseTo(0.3);
    const far = affinity(preference, product(3, 'casa', 90_000), reco.preference);
    expect(far).toBeGreaterThan(0.7);
    expect(far).toBeLessThan(0.71);
  });

  it('003/AC-7.1: click probability grows with user-product affinity', () => {
    expect(clickProbability(0.2, 0, reco)).toBeLessThan(clickProbability(0.8, 0, reco));
    expect(clickProbability(1, 0, reco)).toBeCloseTo(reco.rates.baseCtr);
    expect(clickProbability(0, 0, reco)).toBe(0);
    expect(purchaseProbability(0.5, reco)).toBeCloseTo(reco.rates.basePurchase * 0.5);
    const clamped = { ...reco, rates: { ...reco.rates, baseCtr: 1 } };
    expect(clickProbability(1, 0, clamped)).toBeLessThanOrEqual(1);
  });

  it('003/AC-7.1: click probability falls with position and eta = 0 removes the bias', () => {
    expect(positionBias(0, 1)).toBe(1);
    expect(positionBias(1, 1)).toBeCloseTo(0.5);
    expect(positionBias(7, 1)).toBeCloseTo(1 / 8);
    for (let p = 0; p < 7; p++) {
      expect(clickProbability(0.9, p + 1, reco)).toBeLessThan(clickProbability(0.9, p, reco));
    }
    const flat = { ...reco, positionBias: { eta: 0 } };
    expect(clickProbability(0.9, 7, flat)).toBe(clickProbability(0.9, 0, flat));
  });

  it('003/AC-7.1: a list sorted by true affinity gets a higher expected ctr than a random list', () => {
    const rng = createRng(11);
    let sorted = 0;
    let shuffled = 0;
    for (let u = 0; u < 300; u++) {
      const preference = drawPreference(rng, reco.preference, range);
      const byAffinity = [...catalog]
        .sort(
          (a, b) =>
            affinity(preference, b, reco.preference) - affinity(preference, a, reco.preference),
        )
        .slice(0, reco.limit);
      const random = Array.from(
        { length: reco.limit },
        () => catalog[Math.floor(rng() * catalog.length)] ?? catalog[0],
      ).filter((p): p is CatalogProduct => p !== undefined);
      sorted += expectedCtr(byAffinity, preference, reco);
      shuffled += expectedCtr(random, preference, reco);
    }
    expect(sorted).toBeGreaterThan(shuffled * 1.3);
  });

  it('003/AC-7.2: the same seed draws the same preferences', () => {
    const a = drawPreference(createRng(99), reco.preference, range);
    const b = drawPreference(createRng(99), reco.preference, range);
    const c = drawPreference(createRng(100), reco.preference, range);
    expect(b).toEqual(a);
    expect(c).not.toEqual(a);
  });

  it('expectedCtr of an empty list is 0', () => {
    const preference = drawPreference(createRng(1), reco.preference, range);
    expect(expectedCtr([], preference, reco)).toBe(0);
  });

  it('003/AC-7.2: browsing picks products the user likes more often', () => {
    const preference: LatentPreference = {
      categoryWeights: { casa: 1, cozinha: 0, escritorio: 0, lazer: 0 },
      priceCenterCents: 10_000,
      priceSigma: 0.5,
    };
    const rng = createRng(5);
    let casa = 0;
    for (let i = 0; i < 2_000; i++) {
      if (pickByAffinity(rng, catalog, preference, reco.preference).category === 'casa') casa += 1;
    }
    expect(casa / 2_000).toBeGreaterThan(0.4);
    expect(() => pickByAffinity(rng, [], preference, reco.preference)).toThrow(/empty/);
  });
});
