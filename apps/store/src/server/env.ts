import { parseEnv } from '@lever/schemas';
import { z } from 'zod';

import { stubOverridesSchema } from '@/lever/stub-overrides';

// `.env` files often carry `KEY=` for unset values; treat them as absent.
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const stubOverridesJson = z.string().transform((value, ctx) => {
  try {
    return stubOverridesSchema.parse(JSON.parse(value));
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be JSON in the stub overrides format' });
    return z.NEVER;
  }
});

export const LEVER_ADAPTER_MODES = ['sdk', 'stub'] as const;

export const storeEnvSchema = z
  .object({
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    // 'sdk' uses @lever/sdk against the decision service; 'stub' needs nothing (store plan, D1).
    LEVER_ADAPTER: z.enum(LEVER_ADAPTER_MODES).default('sdk'),
    LEVER_DECISION_URL: z.url().default('http://localhost:4000'),
    LEVER_API_KEY: optional(z.string().min(1)),
    // Collector that receives the business events and the exposures (spec 002, store-002 D6).
    // Without it the SDK runs without `events` and the store behaves as in phase 1.
    LEVER_COLLECTOR_URL: optional(z.url()),
    // Postgres with the catalog (003, FR-001) and the completed orders (store-002 D6). Every
    // page that shows products needs it, also in stub mode (store-003 D8).
    DATABASE_URL: optional(z.string().min(1)),
    // Recommendation service (spec 003). Without it the showcase is omitted (store-003 D4).
    LEVER_RECOMMENDATION_URL: optional(z.url()),
    // How long the showcase waits for the service before falling back (NFR-002, AC-6.6).
    RECOMMENDATION_TIMEOUT_MS: z.coerce.number().int().min(1).max(10_000).default(150),
    // Project whose `products` are the catalog: the seed's demo project by default.
    STORE_PROJECT_SLUG: z.string().min(1).default('demo-store'),
    // Values forced for everyone by the stub adapter, e.g. {"flags":{"new-banner":true}}.
    LEVER_STUB_OVERRIDES: optional(stubOverridesJson),
    // Signs the fictitious account cookie (store plan, D4 and Q2).
    STORE_SESSION_SECRET: z.string().min(16),
  })
  .superRefine((env, ctx) => {
    if (env.LEVER_ADAPTER === 'sdk' && env.LEVER_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'is required when LEVER_ADAPTER=sdk (or set LEVER_ADAPTER=stub)',
        path: ['LEVER_API_KEY'],
      });
    }
  });
export type StoreEnv = z.infer<typeof storeEnvSchema>;

let cached: StoreEnv | undefined;

/** Read on first use, because `next build` imports server code without a runtime environment. */
export function storeEnv(): StoreEnv {
  cached ??= parseEnv(storeEnvSchema, process.env);
  return cached;
}

export type LeverAdapterMode = (typeof LEVER_ADAPTER_MODES)[number];

export function leverAdapterMode(): LeverAdapterMode {
  return storeEnv().LEVER_ADAPTER;
}
