// Simulated truth of the reco-model scenario (003, plan-traffic D2, D3): what each synthetic user
// likes and how the position in the showcase discounts a click. This is sampling to generate data
// with a known truth, like `random.ts`; no model, ranking or statistics lives here.

import { PRODUCT_CATEGORIES, type Product, type ProductCategory } from '@lever/schemas';

import { gamma, uniformInt, type Rng } from './random.js';
import type { RecommendationSettings } from './scenario.js';

/** The catalog fields the simulated user reacts to. */
export type CatalogProduct = Pick<Product, 'productId' | 'category' | 'priceCents'>;

export interface LatentPreference {
  /** Dirichlet weights over the categories; they add up to 1. */
  categoryWeights: Record<ProductCategory, number>;
  /** Centre of the preferred price band. */
  priceCenterCents: number;
  /** Width of the band on the log scale. */
  priceSigma: number;
}

export interface PriceRange {
  minCents: number;
  maxCents: number;
}

/**
 * Draws a user's latent preference: category weights ~ Dirichlet(categoryAlpha) and a price band
 * centred at a log-uniform point of the catalog's price range, with width `priceSigma`.
 */
export function drawPreference(
  rng: Rng,
  config: RecommendationSettings['preference'],
  range: PriceRange,
): LatentPreference {
  const draws = PRODUCT_CATEGORIES.map(() => gamma(rng, config.categoryAlpha));
  const total = draws.reduce((sum, value) => sum + value, 0);
  const categoryWeights = {} as Record<ProductCategory, number>;
  PRODUCT_CATEGORIES.forEach((category, i) => {
    categoryWeights[category] = (draws[i] ?? 0) / total;
  });
  const logMin = Math.log(range.minCents);
  const logMax = Math.log(range.maxCents);
  const center = Math.exp(logMin + rng() * (logMax - logMin));
  return {
    categoryWeights,
    priceCenterCents: Math.min(range.maxCents, Math.max(range.minCents, center)),
    priceSigma: config.priceSigma,
  };
}

/**
 * True affinity of a user for a product, in [0, 1]:
 * `(wCategory · weight[category] + wPrice · exp(-ln(price/centre)² / (2σ²))) / (wCategory + wPrice)`.
 */
export function affinity(
  preference: LatentPreference,
  product: CatalogProduct,
  config: RecommendationSettings['preference'],
): number {
  const logRatio = Math.log(product.priceCents / preference.priceCenterCents);
  const price = Math.exp(-(logRatio * logRatio) / (2 * preference.priceSigma ** 2));
  const category = preference.categoryWeights[product.category];
  return (config.wCategory * category + config.wPrice * price) / (config.wCategory + config.wPrice);
}

/** `1 / (1 + position)^eta`, positions from 0; `eta = 0` gives 1 everywhere (D3). */
export function positionBias(position: number, eta: number): number {
  return 1 / Math.pow(1 + position, eta);
}

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** `clamp(baseCtr · affinity · bias(position))`, positions from 0. */
export function clickProbability(
  affinityValue: number,
  position: number,
  reco: Pick<RecommendationSettings, 'rates' | 'positionBias'>,
): number {
  return clamp(reco.rates.baseCtr * affinityValue * positionBias(position, reco.positionBias.eta));
}

/** `clamp(basePurchase · affinity)`. */
export function purchaseProbability(
  affinityValue: number,
  reco: Pick<RecommendationSettings, 'rates'>,
): number {
  return clamp(reco.rates.basePurchase * affinityValue);
}

/** Expected click-through rate of a shown list for a user: mean click probability per slot. */
export function expectedCtr(
  list: readonly CatalogProduct[],
  preference: LatentPreference,
  reco: Pick<RecommendationSettings, 'rates' | 'positionBias' | 'preference'>,
): number {
  if (list.length === 0) return 0;
  let sum = 0;
  list.forEach((product, position) => {
    sum += clickProbability(affinity(preference, product, reco.preference), position, reco);
  });
  return sum / list.length;
}

/**
 * Browsing choice: among `candidates` products drawn uniformly from the catalog (a synthetic
 * category or search page), picks one with probability proportional to the user's affinity.
 */
export function pickByAffinity(
  rng: Rng,
  catalog: readonly CatalogProduct[],
  preference: LatentPreference,
  config: RecommendationSettings['preference'],
  candidates = 20,
): CatalogProduct {
  const pool: CatalogProduct[] = [];
  for (let i = 0; i < candidates; i++) {
    const product = catalog[uniformInt(rng, 0, catalog.length - 1)];
    if (product !== undefined) pool.push(product);
  }
  const [first] = pool;
  if (first === undefined) throw new RangeError('the catalog is empty');
  const weights = pool.map((product) => affinity(preference, product, config));
  let target = rng() * weights.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < pool.length; i++) {
    target -= weights[i] ?? 0;
    if (target < 0) return pool[i] ?? first;
  }
  return first;
}
