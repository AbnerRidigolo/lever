// Behaviour of a synthetic user in the reco-model scenario (003, plan-traffic T4). The user reacts
// only to the list the service returned and to its own latent preference; the variant is never an
// input (AC-7.3). No ranking happens here: the order is the service's.

import {
  RECO_FALLBACKS,
  type EventProperties,
  type RecoEventName,
  type RecoEventProperties,
  type RecommendationResponse,
  type RecoSlot,
} from '@lever/schemas';

import type { Catalog } from './catalog.js';
import { TrafficRunError } from './drivers/sdk.js';
import {
  affinity,
  clickProbability,
  pickByAffinity,
  purchaseProbability,
  type CatalogProduct,
  type LatentPreference,
} from './preference.js';
import { bernoulli, uniformInt, type Rng } from './random.js';
import type { RecommendationSettings } from './scenario.js';
import { orderId, type StepName } from './user-model.js';

export type RecoStepName = StepName | RecoEventName;

export interface RecoStep {
  name: RecoStepName;
  properties: EventProperties;
}

/** What the simulated user sees: the service's answer and the slot it was shown in. */
export type RecoList = RecommendationResponse & { slot: RecoSlot };

export interface RecoContext {
  catalog: Catalog;
  reco: RecommendationSettings;
}

export interface RecoSession {
  steps: RecoStep[];
  /** True affinity and click probability of each shown item, in display order. */
  truth: { affinity: number[]; clickProbability: number[] };
}

function productOf(context: RecoContext, productId: string): Catalog['products'][number] {
  const product = context.catalog.byId.get(productId);
  if (product === undefined) {
    throw new TrafficRunError(
      `the recommendation service returned ${productId}, not in the catalog`,
    );
  }
  return product;
}

/** add_to_cart → checkout_start → purchase of one unit of `product`, priced from the catalog. */
function buySteps(rng: Rng, product: CatalogProduct): RecoStep[] {
  const quantity = uniformInt(rng, 1, 2);
  return [
    { name: 'add_to_cart', properties: { productId: product.productId, quantity } },
    { name: 'checkout_start', properties: {} },
    {
      name: 'purchase',
      properties: {
        orderId: orderId(rng),
        revenueCents: product.priceCents * quantity,
        itemCount: quantity,
      },
    },
  ];
}

/**
 * One showcase view: a `reco_impression` for every displayed item (AC-6.3), then, per item, a
 * click with probability `clickProbability(affinity, position)`; a click yields `reco_click` and
 * `product_view`, and a purchase with `purchaseProbability(affinity)`.
 */
export function simulateRecoSession(
  list: RecoList,
  preference: LatentPreference,
  context: RecoContext,
  rng: Rng,
): RecoSession {
  const items = [...list.items].sort((a, b) => a.position - b.position);
  const steps: RecoStep[] = [];
  const truth: RecoSession['truth'] = { affinity: [], clickProbability: [] };
  const eventOf = (productId: string, position: number): RecoEventProperties => ({
    recommendationId: list.recommendationId,
    productId,
    position,
    slot: list.slot,
    modelVersion: list.modelVersion,
  });

  const shown = items.map((item, index) => {
    const product = productOf(context, item.productId);
    const value = affinity(preference, product, context.reco.preference);
    const click = clickProbability(value, index, context.reco);
    truth.affinity.push(value);
    truth.clickProbability.push(click);
    steps.push({ name: 'reco_impression', properties: eventOf(item.productId, item.position) });
    return { item, product, value, click };
  });
  for (const { item, product, value, click } of shown) {
    if (!bernoulli(rng, click)) continue;
    steps.push({ name: 'reco_click', properties: eventOf(item.productId, item.position) });
    steps.push({ name: 'product_view', properties: { productId: item.productId } });
    if (bernoulli(rng, purchaseProbability(value, context.reco)))
      steps.push(...buySteps(rng, product));
  }
  return { steps, truth };
}

/**
 * Training history (AC-7.2): `historySessions` browsing sessions on synthetic category or search
 * pages, without the service. Each views a product picked by affinity and buys it with
 * `purchaseProbability(affinity)`. No reco events.
 */
export function simulateRecoHistory(
  preference: LatentPreference,
  context: RecoContext,
  rng: Rng,
): RecoStep[] {
  const steps: RecoStep[] = [];
  for (let session = 0; session < context.reco.historySessions; session++) {
    const product = pickByAffinity(
      rng,
      context.catalog.products,
      preference,
      context.reco.preference,
    );
    steps.push({ name: 'page_view', properties: { path: `/categories/${product.category}` } });
    steps.push({ name: 'product_view', properties: { productId: product.productId } });
    const value = affinity(preference, product, context.reco.preference);
    if (bernoulli(rng, purchaseProbability(value, context.reco)))
      steps.push(...buySteps(rng, product));
  }
  return steps;
}

/** Injected truth of the experiment phase, for the report (no estimate, only sums). */
export interface RecoTally {
  responsesByFallback: Record<'none' | (typeof RECO_FALLBACKS)[number], number>;
  sessions: number;
  impressions: number;
  clicks: number;
  purchases: number;
  /** Sum of the click probabilities of every shown item: the expected number of clicks. */
  expectedClicks: number;
  affinitySumByPosition: number[];
  impressionsByPosition: number[];
}

export function createRecoTally(limit: number): RecoTally {
  const responsesByFallback = { none: 0 } as RecoTally['responsesByFallback'];
  for (const fallback of RECO_FALLBACKS) responsesByFallback[fallback] = 0;
  return {
    responsesByFallback,
    sessions: 0,
    impressions: 0,
    clicks: 0,
    purchases: 0,
    expectedClicks: 0,
    affinitySumByPosition: Array.from({ length: limit }, () => 0),
    impressionsByPosition: Array.from({ length: limit }, () => 0),
  };
}

export function recordSession(tally: RecoTally, list: RecoList, session: RecoSession): void {
  tally.responsesByFallback[list.fallback ?? 'none'] += 1;
  tally.sessions += 1;
  session.truth.affinity.forEach((value, index) => {
    tally.affinitySumByPosition[index] = (tally.affinitySumByPosition[index] ?? 0) + value;
    tally.impressionsByPosition[index] = (tally.impressionsByPosition[index] ?? 0) + 1;
    tally.expectedClicks += session.truth.clickProbability[index] ?? 0;
  });
  for (const step of session.steps) {
    if (step.name === 'reco_impression') tally.impressions += 1;
    else if (step.name === 'reco_click') tally.clicks += 1;
    else if (step.name === 'purchase') tally.purchases += 1;
  }
}
