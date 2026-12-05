import type { EventProperties, UserContext } from '@lever/schemas';

import { bernoulli, lognormal, standardNormal, uniformInt, type Rng } from './random.js';
import { applyLift, type CheckoutScenario, type TrafficScenario } from './scenario.js';

/** Product ids of the store catalog (`apps/store/src/catalog/products.json`, 24 products). */
export const STORE_PRODUCT_COUNT = 24;
const ORDER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type StepName =
  'page_view' | 'product_view' | 'add_to_cart' | 'checkout_start' | 'checkout_error' | 'purchase';

/** One `track` call: the store's event name and properties (store-002). */
export interface UserStep {
  name: StepName;
  properties: EventProperties;
}

/** Pre-period behaviour, drawn before the exposure and independent of the variant (D3). */
export interface UserHistory {
  steps: UserStep[];
  /** Normal latent shared with the in-experiment revenue; carries the configured correlation. */
  latent: number;
}

export interface SimulatedUser {
  history: UserStep[];
  funnel: UserStep[];
}

/** Synthetic id `syn_<seed>_<n>`, and only the scenario's attributes: no personal data. */
export function createSyntheticUser(
  scenario: Pick<TrafficScenario, 'seed' | 'attributes'>,
  index: number,
): UserContext {
  return {
    id: `syn_${String(scenario.seed)}_${String(index)}`,
    attributes: { ...scenario.attributes },
  };
}

function productId(rng: Rng): string {
  return `prd-${String(uniformInt(rng, 1, STORE_PRODUCT_COUNT)).padStart(4, '0')}`;
}

export function orderId(rng: Rng): string {
  let suffix = '';
  for (let i = 0; i < 8; i++) suffix += ORDER_ALPHABET.charAt(uniformInt(rng, 0, 31));
  return `LV-${suffix}`;
}

/** Layout the store shows for a `checkout-layout` variant; the control without one. */
function layoutOf(variantKey: string | null): string {
  return variantKey ?? 'one-page';
}

function purchaseStep(rng: Rng, revenueCents: number, quantity: number, layout: string): UserStep {
  return {
    name: 'purchase',
    properties: {
      orderId: orderId(rng),
      revenueCents: Math.max(1, Math.round(revenueCents)),
      itemCount: quantity,
      layout,
    },
  };
}

/**
 * Pre-period: with history enabled, the user purchased with the baseline conversion rate and a
 * revenue drawn from the baseline distribution, through a latent normal shared with the
 * in-experiment revenue. The same draws happen whatever the variant.
 */
export function simulateHistory(scenario: CheckoutScenario, rng: Rng): UserHistory {
  const latent = standardNormal(rng);
  if (!scenario.history.enabled) return { steps: [], latent };
  const purchased = bernoulli(rng, scenario.baseline.conversionRate);
  const quantity = uniformInt(rng, 1, 3);
  const amount = lognormal(latent, scenario.revenue.meanCents, scenario.revenue.sigma);
  const step = purchaseStep(rng, amount, quantity, layoutOf(null));
  return { steps: purchased ? [step] : [], latent };
}

/**
 * The funnel after the exposure. Conversion is the configured per-user rate plus the variant's
 * lift; purchase happens only after a checkout start, so its conditional rate is the conversion
 * divided by the share that reaches the checkout.
 */
export function simulateFunnel(
  scenario: CheckoutScenario,
  rng: Rng,
  variantKey: string,
  history: UserHistory,
): UserStep[] {
  const { baseline, revenue } = scenario;
  const effect = scenario.effects[variantKey];
  const conversion = applyLift(baseline.conversionRate, effect?.conversionLift);
  const meanCents = applyLift(revenue.meanCents, effect?.revenueLift);
  const reach = baseline.productViewRate * baseline.addToCartRate * baseline.checkoutStartRate;
  const layout = layoutOf(variantKey);

  const steps: UserStep[] = [{ name: 'page_view', properties: { path: '/' } }];
  if (!bernoulli(rng, baseline.productViewRate)) return steps;
  const product = productId(rng);
  steps.push({ name: 'product_view', properties: { productId: product } });
  if (!bernoulli(rng, baseline.addToCartRate)) return steps;
  const quantity = uniformInt(rng, 1, 3);
  steps.push({ name: 'add_to_cart', properties: { productId: product, quantity } });
  if (!bernoulli(rng, baseline.checkoutStartRate)) return steps;
  steps.push({ name: 'checkout_start', properties: { layout } });
  if (bernoulli(rng, baseline.checkoutErrorRate)) {
    steps.push({ name: 'checkout_error', properties: { layout, reason: 'invalid_form' } });
  }
  if (!bernoulli(rng, reach === 0 ? 0 : conversion / reach)) return steps;

  const rho = scenario.history.enabled ? scenario.history.correlation : 0;
  const z = rho * history.latent + Math.sqrt(1 - rho * rho) * standardNormal(rng);
  steps.push(purchaseStep(rng, lognormal(z, meanCents, revenue.sigma), quantity, layout));
  return steps;
}

/** History and funnel of one user; pure, no network (plan-traffic, T2). */
export function simulateUser(
  scenario: CheckoutScenario,
  rng: Rng,
  variantKey: string,
): SimulatedUser {
  const history = simulateHistory(scenario, rng);
  return { history: history.steps, funnel: simulateFunnel(scenario, rng, variantKey, history) };
}
