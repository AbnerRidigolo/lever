import type { CheckoutScenario, TrafficScenario } from '../src/scenario.js';

/** A valid scenario as plain JSON; `overrides` replace top-level fields. */
export function scenarioInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seed: 42,
    users: 1000,
    experimentKey: 'checkout-layout',
    environment: 'development',
    baseline: {
      productViewRate: 0.6,
      addToCartRate: 0.4,
      checkoutStartRate: 0.7,
      checkoutErrorRate: 0.1,
      conversionRate: 0.1,
    },
    revenue: { distribution: 'lognormal', meanCents: 18_000, sigma: 0.6 },
    history: { correlation: 0.7, enabled: true },
    effects: { 'multi-step': { conversionLift: { kind: 'absolute', value: 0.01 } } },
    rate: { concurrency: 4 },
    ...overrides,
  };
}

export type { CheckoutScenario, TrafficScenario };

/** A valid `reco-model` scenario as plain JSON; `overrides` replace top-level fields. */
export function recoScenarioInput(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    seed: 7,
    users: 200,
    experimentKey: 'reco-model',
    environment: 'development',
    rate: { concurrency: 1 },
    recommendation: {
      preference: { categoryAlpha: 0.3, priceSigma: 0.5, wCategory: 0.7, wPrice: 0.3 },
      positionBias: { eta: 1 },
      rates: { sessionRate: 1, baseCtr: 0.3, basePurchase: 0.2 },
      slots: ['home'],
      limit: 8,
      historySessions: 3,
    },
    ...overrides,
  };
}
