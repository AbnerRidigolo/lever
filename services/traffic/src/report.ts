import type { LeverEventMetrics } from '@lever/sdk';
import { z } from 'zod';

import type { DriverResult } from './drivers/sdk.js';
import { applyLift, KNOWN_VARIANTS, type CheckoutScenario } from './scenario.js';

const count = z.int().min(0);

/**
 * The injected truth of a run (plan-traffic, "Relatório"): parameters and counts only, never an
 * estimate, interval or test (that is the author's statistics).
 */
export const trafficReportSchema = z.object({
  mode: z.enum(['sdk', 'store']),
  scenario: z.object({
    seed: count,
    users: count,
    experimentKey: z.string(),
    environment: z.string(),
  }),
  injected: z.record(
    z.string(),
    z.object({ conversionRate: z.number(), meanRevenueCents: z.number() }),
  ),
  users: z.object({ total: count, byVariant: z.record(z.string(), count), unassigned: count }),
  events: z.object({ tracked: z.record(z.string(), count) }),
  sdk: z
    .object({
      enqueued: count,
      sent: count,
      retried: count,
      dropped: count,
      rejected: count,
      queueSize: count,
    })
    .nullable(),
  /** Store mode only: orders the store confirmed. */
  store: z.object({ ordersPlaced: count }).optional(),
});
export type TrafficReport = z.infer<typeof trafficReportSchema>;

export function buildReport(
  scenario: CheckoutScenario,
  result: DriverResult,
  sdk: LeverEventMetrics | null,
  mode: TrafficReport['mode'] = 'sdk',
): TrafficReport {
  const injected: TrafficReport['injected'] = {};
  for (const variantKey of KNOWN_VARIANTS[scenario.experimentKey] ?? []) {
    const effect = scenario.effects[variantKey];
    injected[variantKey] = {
      conversionRate: applyLift(scenario.baseline.conversionRate, effect?.conversionLift),
      meanRevenueCents: applyLift(scenario.revenue.meanCents, effect?.revenueLift),
    };
  }
  const tracked: Record<string, number> = {};
  for (const [name, value] of Object.entries(result.tracked)) tracked[name] = value;
  return trafficReportSchema.parse({
    mode,
    scenario: {
      seed: scenario.seed,
      users: scenario.users,
      experimentKey: scenario.experimentKey,
      environment: scenario.environment,
    },
    injected,
    users: {
      total: scenario.users,
      byVariant: result.usersByVariant,
      unassigned: result.unassignedUsers,
    },
    events: { tracked },
    sdk,
    ...('ordersPlaced' in result && typeof result.ordersPlaced === 'number'
      ? { store: { ordersPlaced: result.ordersPlaced } }
      : {}),
  });
}
