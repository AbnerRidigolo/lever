import { readFile } from 'node:fs/promises';

import {
  modelVersionLabelSchema,
  RECO_LIMIT_DEFAULT,
  RECO_LIMIT_MAX,
  RECO_SLOTS,
  recoSlotSchema,
} from '@lever/schemas';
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
  'reco-model': ['v1', 'v2'],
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

/** Fields every scenario shares, whatever the experiment. */
const commonFields = {
  seed: z.int().min(0).max(4_294_967_295),
  users: z.int().min(1).max(10_000_000),
  environment: z.enum(['development', 'production']),
  /** Attributes every synthetic user carries, for segment targeting (no personal data). */
  attributes: z
    .record(z.string().min(1).max(128), z.union([z.string().max(256), z.number(), z.boolean()]))
    .default({}),
  rate: z.object({
    usersPerSecond: z.number().positive().optional(),
    concurrency: z.int().min(1).max(1000).default(1),
  }),
};

export const checkoutScenarioSchema = z
  .object({
    ...commonFields,
    experimentKey: z.literal('checkout-layout'),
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
  })
  .superRefine((scenario, ctx) => {
    const known = KNOWN_VARIANTS[scenario.experimentKey] ?? [];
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
export type CheckoutScenario = z.infer<typeof checkoutScenarioSchema>;

/**
 * Simulated truth of the `reco-model` scenario (003, plan-traffic D2, D3, D6). It describes how
 * synthetic users behave, never how a model ranks: there is no per-variant effect (AC-7.3).
 */
const recommendationSchema = z
  .object({
    /** Latent preference: Dirichlet(α) over categories and a log-normal price band (D2). */
    preference: z.object({
      /** Dirichlet concentration; low values make users focus on few categories. */
      categoryAlpha: z.number().positive().max(100),
      /** Width, on the log scale, of the user's preferred price band. */
      priceSigma: z.number().positive().max(5),
      wCategory: z.number().min(0),
      wPrice: z.number().min(0),
    }),
    /** `bias(p) = 1 / (1 + p)^eta`, positions from 0; `eta = 0` removes the bias (D3). */
    positionBias: z.object({ eta: z.number().min(0).max(10) }),
    rates: z.object({
      /** Probability that a user sees each configured slot's showcase in the experiment. */
      sessionRate: rate,
      /** Click probability of a perfect-affinity item at the first position. */
      baseCtr: rate,
      /** Purchase probability of a clicked (or browsed) perfect-affinity item. */
      basePurchase: rate,
    }),
    slots: z.array(recoSlotSchema).min(1).max(RECO_SLOTS.length).default(['home']),
    limit: z.int().min(1).max(RECO_LIMIT_MAX).default(RECO_LIMIT_DEFAULT),
    /** Browsing sessions per user in the history phase (training data, AC-7.2). */
    historySessions: z.int().min(0).max(100),
    /** Model version the sdk mode asks the service for, per variant (D6). */
    variantModels: z.record(z.string().min(1), modelVersionLabelSchema).optional(),
  })
  .superRefine((reco, ctx) => {
    if (reco.preference.wCategory + reco.preference.wPrice <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['preference', 'wCategory'],
        message: 'wCategory + wPrice must be positive',
      });
    }
    const known = KNOWN_VARIANTS['reco-model'] ?? [];
    for (const variantKey of Object.keys(reco.variantModels ?? {})) {
      if (!known.includes(variantKey)) {
        ctx.addIssue({
          code: 'custom',
          path: ['variantModels', variantKey],
          message: `unknown variant key; known: ${known.join(', ')}`,
        });
      }
    }
  });
export type RecommendationSettings = z.infer<typeof recommendationSchema>;

export const recoScenarioSchema = z.object({
  ...commonFields,
  experimentKey: z.literal('reco-model'),
  recommendation: recommendationSchema,
  /** Behaviour comes only from the list the service returned (AC-7.3). */
  effects: z
    .undefined({ error: 'the reco-model scenario has no per-variant effects (AC-7.3)' })
    .optional(),
});
export type RecoScenario = z.infer<typeof recoScenarioSchema>;

export const trafficScenarioSchema = z.discriminatedUnion(
  'experimentKey',
  [checkoutScenarioSchema, recoScenarioSchema],
  {
    error: () => `unknown experiment; known: ${Object.keys(KNOWN_VARIANTS).join(', ')}`,
  },
);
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
    const issues = [...result.error.issues];
    // Without a known experimentKey the union stops at the discriminator; still report the
    // shared fields so the message lists every problem.
    const common = z.object(commonFields).safeParse(input);
    if (issues.every((issue) => issue.path[0] === 'experimentKey' || issue.path.length === 0)) {
      if (!common.success) issues.push(...common.error.issues);
    }
    const details = issues
      .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ScenarioError(`invalid ${source}: ${details}`);
  }
  return result.data;
}

/** Parses a scenario that must be a `checkout-layout` one (the 002 funnel). */
export function parseCheckoutScenario(input: unknown, source = 'scenario'): CheckoutScenario {
  const scenario = parseScenario(input, source);
  if (scenario.experimentKey !== 'checkout-layout') {
    throw new ScenarioError(`${source} is not a checkout-layout scenario`);
  }
  return scenario;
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
