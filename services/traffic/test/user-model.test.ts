import { trackEventSchema } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { createRng, deriveSeed } from '../src/random.js';
import { parseCheckoutScenario, type CheckoutScenario } from '../src/scenario.js';
import {
  createSyntheticUser,
  simulateUser,
  type SimulatedUser,
  type UserStep,
} from '../src/user-model.js';
import { scenarioInput } from './fixtures.js';

const N = 100_000;
const scenario = parseCheckoutScenario(scenarioInput({ attributes: { segment: 'synthetic' } }));

function simulateMany(s: CheckoutScenario, variantKey: string, n = N): SimulatedUser[] {
  return Array.from({ length: n }, (_, index) =>
    simulateUser(s, createRng(deriveSeed(s.seed, index)), variantKey),
  );
}

const purchase = (steps: UserStep[]): UserStep | undefined =>
  steps.find((step) => step.name === 'purchase');
const revenue = (step: UserStep | undefined): number =>
  step === undefined ? 0 : Number(step.properties.revenueCents);

function conversion(users: SimulatedUser[]): number {
  return users.filter((user) => purchase(user.funnel) !== undefined).length / users.length;
}

describe('simulateUser', () => {
  it('002/AC-9.1: the same seed produces the same users and events', () => {
    const a = simulateMany(scenario, 'one-page', 500);
    const b = simulateMany(scenario, 'one-page', 500);
    expect(b).toEqual(a);
    const other = simulateMany(parseCheckoutScenario(scenarioInput({ seed: 43 })), 'one-page', 500);
    expect(other).not.toEqual(a);
  });

  it('history does not depend on the variant (it happens before the exposure)', () => {
    for (let index = 0; index < 200; index++) {
      const control = simulateUser(scenario, createRng(index), 'one-page');
      const treated = simulateUser(scenario, createRng(index), 'multi-step');
      expect(treated.history).toEqual(control.history);
    }
  });

  it('002/AC-9.1: observed conversion matches the configured baseline rate', () => {
    // 4 standard errors of 0.1 over 100,000 users: 0.0038.
    expect(Math.abs(conversion(simulateMany(scenario, 'one-page')) - 0.1)).toBeLessThan(0.004);
  });

  it('002/AC-9.1: the injected lift changes conversion only for the treated variant', () => {
    const control = conversion(simulateMany(scenario, 'one-page'));
    const treated = conversion(simulateMany(scenario, 'multi-step'));
    expect(Math.abs(control - 0.1)).toBeLessThan(0.004);
    // 4 standard errors of 0.11 over 100,000 users: 0.004.
    expect(Math.abs(treated - 0.11)).toBeLessThan(0.004);
  });

  it('002/AC-9.1: revenue follows the configured distribution mean', () => {
    const revenues = simulateMany(scenario, 'one-page')
      .map((user) => purchase(user.funnel))
      .filter((step) => step !== undefined)
      .map(revenue);
    const mean = revenues.reduce((sum, value) => sum + value, 0) / revenues.length;
    // sd = 18,000 * sqrt(e^0.36 - 1) = 11,830; ~10,000 purchases, 4 standard errors: 473.
    expect(Math.abs(mean - 18_000)).toBeLessThan(500);
  });

  it('a relative revenue lift scales the mean revenue of the treated variant', () => {
    const lifted = parseCheckoutScenario(
      scenarioInput({
        effects: {
          'multi-step': {
            conversionLift: { kind: 'absolute', value: 0 },
            revenueLift: { kind: 'relative', value: 0.1 },
          },
        },
      }),
    );
    const revenues = simulateMany(lifted, 'multi-step')
      .map((user) => purchase(user.funnel))
      .filter((step) => step !== undefined)
      .map(revenue);
    const mean = revenues.reduce((sum, value) => sum + value, 0) / revenues.length;
    expect(Math.abs(mean - 19_800)).toBeLessThan(550);
  });

  it('002/AC-9.1: history covariate is correlated with revenue at the configured level', () => {
    const pairs = simulateMany(scenario, 'one-page', 200_000)
      .map((user) => [revenue(purchase(user.history)), revenue(purchase(user.funnel))] as const)
      .filter(([x, y]) => x > 0 && y > 0)
      .map(([x, y]) => [Math.log(x), Math.log(y)] as const);
    const n = pairs.length;
    const mx = pairs.reduce((s, [x]) => s + x, 0) / n;
    const my = pairs.reduce((s, [, y]) => s + y, 0) / n;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (const [x, y] of pairs) {
      sxy += (x - mx) * (y - my);
      sxx += (x - mx) ** 2;
      syy += (y - my) ** 2;
    }
    const r = sxy / Math.sqrt(sxx * syy);
    // ~2,000 pairs; sd of r near 0.7 is (1 - 0.49) / sqrt(2000) = 0.011; 4 of them: 0.046.
    expect(n).toBeGreaterThan(1500);
    expect(Math.abs(r - 0.7)).toBeLessThan(0.05);
  });

  it('emits no history when history is disabled', () => {
    const off = parseCheckoutScenario(
      scenarioInput({ history: { correlation: 0, enabled: false } }),
    );
    expect(simulateMany(off, 'one-page', 1000).every((user) => user.history.length === 0)).toBe(
      true,
    );
  });

  it('every generated event name and properties pass trackEventSchema', () => {
    const names = new Set<string>();
    for (const user of simulateMany(scenario, 'multi-step', 5000)) {
      for (const step of [...user.history, ...user.funnel]) {
        names.add(step.name);
        const parsed = trackEventSchema.safeParse({
          type: 'track',
          eventId: '00000000-0000-4000-8000-000000000000',
          name: step.name,
          userId: createSyntheticUser(scenario, 0).id,
          timestamp: new Date().toISOString(),
          properties: step.properties,
          sdk: { name: '@lever/sdk', version: '0.0.0' },
        });
        expect(parsed.success).toBe(true);
      }
    }
    expect([...names].sort()).toEqual([
      'add_to_cart',
      'checkout_error',
      'checkout_start',
      'page_view',
      'product_view',
      'purchase',
    ]);
  });

  it('steps carry the same properties as the store events', () => {
    const user = simulateMany(scenario, 'multi-step', 2000).find(
      (u) => purchase(u.funnel) !== undefined,
    );
    const keys = Object.fromEntries(
      (user?.funnel ?? []).map((step) => [step.name, Object.keys(step.properties).sort()]),
    );
    expect(keys).toMatchObject({
      page_view: ['path'],
      product_view: ['productId'],
      add_to_cart: ['productId', 'quantity'],
      checkout_start: ['layout'],
      purchase: ['itemCount', 'layout', 'orderId', 'revenueCents'],
    });
    expect(purchase(user?.funnel ?? [])?.properties.layout).toBe('multi-step');
  });

  it('user ids are synthetic and carry no personal data', () => {
    const user = createSyntheticUser(scenario, 12);
    expect(user).toEqual({ id: 'syn_42_12', attributes: { segment: 'synthetic' } });
    const properties = simulateMany(scenario, 'one-page', 2000).flatMap((u) =>
      [...u.history, ...u.funnel].map((step) => step.properties),
    );
    const allowed = new Set(['path', 'productId', 'quantity', 'layout', 'reason', 'orderId']);
    for (const props of properties) {
      for (const key of Object.keys(props)) {
        expect(allowed.has(key) || ['revenueCents', 'itemCount'].includes(key)).toBe(true);
      }
    }
    expect(JSON.stringify(properties)).not.toMatch(/@|email|cpf|phone|address/i);
  });
});
