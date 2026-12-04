import type { TrafficScenario } from '../src/scenario.js';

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

export type { TrafficScenario };
