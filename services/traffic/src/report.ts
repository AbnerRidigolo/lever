import type { LeverEventMetrics } from '@lever/sdk';
import { z } from 'zod';

import { RECO_PHASES, type RecoDriverResult, type RecoPhase } from './drivers/reco.js';
import type { DriverResult } from './drivers/sdk.js';
import { applyLift, KNOWN_VARIANTS, type CheckoutScenario, type RecoScenario } from './scenario.js';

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
  /**
   * reco-model only (003, plan-traffic D4, D7): the phase, its time window and the injected truth
   * of the shown lists. `cutoff` is the end of the history (training data through) in the history
   * report and the start of the experiment in the experiment report.
   */
  reco: z
    .object({
      phase: z.enum(RECO_PHASES),
      startedAt: z.iso.datetime(),
      finishedAt: z.iso.datetime(),
      cutoff: z.iso.datetime(),
      responsesByFallback: z.record(z.string(), count),
      sessions: count,
      impressions: count,
      clicks: count,
      purchases: count,
      /** Mean true click probability of the shown items (no estimate: the simulated truth). */
      expectedCtr: z.number().min(0).max(1),
      meanAffinityByPosition: z.array(z.number().min(0).max(1)),
    })
    .optional(),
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

/** Report of one reco-model phase: counts and the simulated truth, never an estimate. */
export function buildRecoReport(
  scenario: RecoScenario,
  phase: RecoPhase,
  result: Pick<RecoDriverResult, 'usersByVariant' | 'unassignedUsers' | 'tracked' | 'tally'>,
  sdk: LeverEventMetrics | null,
  window: { startedAt: Date; finishedAt: Date },
  options: {
    mode?: TrafficReport['mode'];
    /** Store mode: the fallback is not visible in the page (plan-quality D3). */
    responsesByFallback?: Record<string, number>;
    ordersPlaced?: number;
  } = {},
): TrafficReport {
  const { tally } = result;
  return trafficReportSchema.parse({
    mode: options.mode ?? 'sdk',
    scenario: {
      seed: scenario.seed,
      users: scenario.users,
      experimentKey: scenario.experimentKey,
      environment: scenario.environment,
    },
    injected: {},
    users: {
      total: scenario.users,
      byVariant: result.usersByVariant,
      unassigned: result.unassignedUsers,
    },
    events: { tracked: result.tracked },
    sdk,
    ...(options.ordersPlaced === undefined
      ? {}
      : { store: { ordersPlaced: options.ordersPlaced } }),
    reco: {
      phase,
      startedAt: window.startedAt.toISOString(),
      finishedAt: window.finishedAt.toISOString(),
      cutoff: (phase === 'history' ? window.finishedAt : window.startedAt).toISOString(),
      responsesByFallback: options.responsesByFallback ?? tally.responsesByFallback,
      sessions: tally.sessions,
      impressions: tally.impressions,
      clicks: tally.clicks,
      purchases: tally.purchases,
      expectedCtr: tally.impressions === 0 ? 0 : tally.expectedClicks / tally.impressions,
      meanAffinityByPosition: tally.affinitySumByPosition.map((sum, i) => {
        const shown = tally.impressionsByPosition[i] ?? 0;
        return shown === 0 ? 0 : sum / shown;
      }),
    },
  });
}
