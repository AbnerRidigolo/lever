import { readFile } from 'node:fs/promises';

import { z } from 'zod';

const rate = z.number().min(0).max(1);

/** A lift on conversion (probability) or on mean revenue (cents). */
const liftSchema = z.object({
  kind: z.enum(['absolute', 'relative']),
  value: z.number(),
});
export type Lift = z.infer<typeof liftSchema>;

const effectSchema = z.object({
  conversionLift: liftSchema,
  revenueLift: liftSchema.optional(),
});
export type VariantEffect = z.infer<typeof effectSchema>;

/**
 * Variants of each experiment the generator knows. The generator never assigns them (that is
 * `getVariant`); it only needs the keys to validate effects (plan-traffic, D5).
 */
export const KNOWN_VARIANTS: Record<string, readonly string[]> = {
  'checkout-layout': ['one-page', 'multi-step'],
};

/**
 * Funnel rates. `productViewRate`, `addToCartRate`, `checkoutStartRate` and `checkoutErrorRate`
 * are conditional on the previous step; `conversionRate` is the share of all users who
 * purchase, the per-user conversion the analysis measures, so it must fit in the share that
 * reaches the checkout.
 */
const baselineSchema = z.object({
  productViewRate: rate,
  addToCartRate: rate,
  checkoutStartRate: rate,
  checkoutErrorRate: rate,
  conversionRate: rate,
});
export type Baseline = z.infer<typeof baselineSchema>;

export const trafficScenarioSchema = z
  .object({
    seed: z.int().min(0).max(4_294_967_295),
    users: z.int().min(1).max(10_000_000),
    experimentKey: z.string().min(1),
    environment: z.enum(['development', 'production']),
    /** Attributes every synthetic user carries, for segment targeting (no personal data). */
    attributes: z
      .record(z.string().min(1).max(128), z.union([z.string().max(256), z.number(), z.boolean()]))
      .default({}),
    baseline: baselineSchema,
    revenue: z.object({
      distribution: z.literal('lognormal'),
      meanCents: z.number().positive(),
      sigma: z.number().min(0).max(5),
    }),
    history: z.object({
      /** Correlation, on the log scale, between pre-period and in-experiment revenue (D3). */
      correlation: z.number().min(-1).max(1),
      enabled: z.boolean(),
    }),
    effects: z.record(z.string().min(1), effectSchema).default({}),
    rate: z.object({
      usersPerSecond: z.number().positive().optional(),
      concurrency: z.int().min(1).max(1000).default(1),
    }),
  })
  .superRefine((scenario, ctx) => {
    const known = KNOWN_VARIANTS[scenario.experimentKey];
    if (known === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['experimentKey'],
        message: `unknown experiment; known: ${Object.keys(KNOWN_VARIANTS).join(', ')}`,
      });
      return;
    }
    const { productViewRate, addToCartRate, checkoutStartRate } = scenario.baseline;
    const reach = productViewRate * addToCartRate * checkoutStartRate;
    for (const variantKey of ['', ...Object.keys(scenario.effects)]) {
      if (variantKey !== '' && !known.includes(variantKey)) {
        ctx.addIssue({
          code: 'custom',
          path: ['effects', variantKey],
          message: `unknown variant key; known: ${known.join(', ')}`,
        });
        continue;
      }
      const effect = variantKey === '' ? undefined : scenario.effects[variantKey];
      const conversion = applyLift(scenario.baseline.conversionRate, effect?.conversionLift);
      if (conversion < 0 || conversion > reach + 1e-12) {
        ctx.addIssue({
          code: 'custom',
          path: variantKey === '' ? ['baseline', 'conversionRate'] : ['effects', variantKey],
          message: `conversion ${String(conversion)} must be between 0 and the checkout reach ${String(reach)}`,
        });
      }
    }
  });
export type TrafficScenario = z.infer<typeof trafficScenarioSchema>;

/** Applies a lift to a base value; no lift leaves it unchanged. */
export function applyLift(base: number, lift: Lift | undefined): number {
  if (lift === undefined) return base;
  return lift.kind === 'absolute' ? base + lift.value : base * (1 + lift.value);
}

export class ScenarioError extends Error {
  override readonly name = 'ScenarioError';
}

/** Parses an already-read scenario; throws `ScenarioError` with every issue and its path. */
export function parseScenario(input: unknown, source = 'scenario'): TrafficScenario {
  const result = trafficScenarioSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ScenarioError(`invalid ${source}: ${details}`);
  }
  return result.data;
}

/** Reads and validates a scenario file. */
export async function loadScenario(path: string): Promise<TrafficScenario> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new ScenarioError(`cannot read scenario ${path}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return parseScenario(raw, `scenario ${path}`);
}
