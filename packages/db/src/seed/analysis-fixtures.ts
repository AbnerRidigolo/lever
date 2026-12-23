import {
  experimentResultSchema,
  srmCheckSchema,
  type ExperimentResult,
  type SrmCheck,
} from '@lever/schemas';

import type { Database } from '../client.js';
import { analysisRuns, experimentResults, srmChecks } from '../schema/index.js';
import { checkoutLayoutExperiment, SEED_IDS } from './data.js';

// Analysis results for the agents (spec 004, Q10, plan-base D4). ILLUSTRATIVE NUMBERS written by
// hand: they do NOT come from packages/stats (the author's statistics) and only follow the 002
// row format (effect fields null on the control). All scenarios are about checkout-layout in
// development and need the base seed (`seed()`) to exist.

export const ANALYSIS_FIXTURE_SCENARIOS = ['clearWinner', 'guardrailWorse', 'srmAlert'] as const;
export type AnalysisFixtureScenario = (typeof ANALYSIS_FIXTURE_SCENARIOS)[number];

const RESULT_KEYS = [
  'checkout-conversion:one-page',
  'checkout-conversion:multi-step',
  'revenue-per-user:one-page',
  'revenue-per-user:multi-step',
  'add-to-cart-rate:one-page',
  'add-to-cart-rate:multi-step',
  'checkout-error-rate:one-page',
  'checkout-error-rate:multi-step',
] as const;
type ResultKey = (typeof RESULT_KEYS)[number];

function fixtureId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

interface FixtureIds {
  analysisRun: string;
  srmCheck: string;
  results: Record<ResultKey, string>;
}

function scenarioIds(base: number): FixtureIds {
  return {
    analysisRun: fixtureId(base),
    srmCheck: fixtureId(base + 1),
    results: Object.fromEntries(
      RESULT_KEYS.map((key, index) => [key, fixtureId(base + 2 + index)]),
    ) as Record<ResultKey, string>,
  };
}

/** Fixed ids, so citations in tests and recordings stay stable. */
export const ANALYSIS_FIXTURE_IDS = {
  clearWinner: scenarioIds(0x100),
  guardrailWorse: scenarioIds(0x110),
  srmAlert: scenarioIds(0x120),
} as const satisfies Record<AnalysisFixtureScenario, FixtureIds>;

const control = (
  metricKey: string,
  users: number,
  value: number,
  method: ExperimentResult['method'],
): ExperimentResult =>
  experimentResultSchema.parse({
    metricKey,
    variantKey: 'one-page',
    users,
    value,
    deltaAbs: null,
    deltaRel: null,
    ciLow: null,
    ciHigh: null,
    pValue: null,
    pValueAdjusted: null,
    cuped: false,
    method,
  });

interface Effect {
  users: number;
  value: number;
  deltaAbs: number;
  deltaRel: number;
  ciLow: number;
  ciHigh: number;
  pValue: number;
  pValueAdjusted: number;
}

const treatment = (
  metricKey: string,
  method: ExperimentResult['method'],
  effect: Effect,
): ExperimentResult =>
  experimentResultSchema.parse({
    metricKey,
    variantKey: 'multi-step',
    cuped: false,
    method,
    ...effect,
  });

const CONTROL_USERS = 15_000;
const TREATMENT_USERS = 15_010;

/** Primary significant for multi-step, secondaries not significant, guardrail stable. */
const winnerResults: readonly ExperimentResult[] = [
  control('checkout-conversion', CONTROL_USERS, 0.1, 'z_test_proportions'),
  treatment('checkout-conversion', 'z_test_proportions', {
    users: TREATMENT_USERS,
    value: 0.112,
    deltaAbs: 0.012,
    deltaRel: 0.12,
    ciLow: 0.005,
    ciHigh: 0.019,
    pValue: 0.0011,
    pValueAdjusted: 0.0011,
  }),
  control('revenue-per-user', CONTROL_USERS, 820.5, 'welch_t_test'),
  treatment('revenue-per-user', 'welch_t_test', {
    users: TREATMENT_USERS,
    value: 851.2,
    deltaAbs: 30.7,
    deltaRel: 0.0374,
    ciLow: -5.1,
    ciHigh: 66.5,
    pValue: 0.093,
    pValueAdjusted: 0.186,
  }),
  control('add-to-cart-rate', CONTROL_USERS, 0.081, 'delta_method'),
  treatment('add-to-cart-rate', 'delta_method', {
    users: TREATMENT_USERS,
    value: 0.083,
    deltaAbs: 0.002,
    deltaRel: 0.0247,
    ciLow: -0.001,
    ciHigh: 0.005,
    pValue: 0.21,
    pValueAdjusted: 0.21,
  }),
  control('checkout-error-rate', CONTROL_USERS, 0.02, 'z_test_proportions'),
  treatment('checkout-error-rate', 'z_test_proportions', {
    users: TREATMENT_USERS,
    value: 0.0198,
    deltaAbs: -0.0002,
    deltaRel: -0.01,
    ciLow: -0.0034,
    ciHigh: 0.003,
    pValue: 0.9,
    pValueAdjusted: 0.9,
  }),
];

/** Same as the winner, but the guardrail (checkout errors, lower is better) gets worse. */
const guardrailWorseResults: readonly ExperimentResult[] = winnerResults.map((row) =>
  row.metricKey === 'checkout-error-rate' && row.variantKey === 'multi-step'
    ? treatment('checkout-error-rate', 'z_test_proportions', {
        users: TREATMENT_USERS,
        value: 0.026,
        deltaAbs: 0.006,
        deltaRel: 0.3,
        ciLow: 0.0028,
        ciHigh: 0.0092,
        pValue: 0.0002,
        pValueAdjusted: 0.0004,
      })
    : row,
);

export interface AnalysisFixture {
  ids: FixtureIds;
  startedAt: Date;
  finishedAt: Date;
  dataThrough: Date;
  results: readonly ExperimentResult[];
  srm: SrmCheck;
}

const balancedSrm = srmCheckSchema.parse({
  observed: { 'one-page': CONTROL_USERS, 'multi-step': TREATMENT_USERS },
  expected: { 'one-page': 15_005, 'multi-step': 15_005 },
  pValue: 0.94,
  excludedUsers: 0,
});

/** Later scenarios start later, so the one inserted last is the latest run of the environment. */
export const analysisFixtures = {
  clearWinner: {
    ids: ANALYSIS_FIXTURE_IDS.clearWinner,
    startedAt: new Date('2026-12-01T03:00:00.000Z'),
    finishedAt: new Date('2026-12-01T03:05:00.000Z'),
    dataThrough: new Date('2026-12-01T00:00:00.000Z'),
    results: winnerResults,
    srm: balancedSrm,
  },
  guardrailWorse: {
    ids: ANALYSIS_FIXTURE_IDS.guardrailWorse,
    startedAt: new Date('2026-12-02T03:00:00.000Z'),
    finishedAt: new Date('2026-12-02T03:05:00.000Z'),
    dataThrough: new Date('2026-12-02T00:00:00.000Z'),
    results: guardrailWorseResults,
    srm: balancedSrm,
  },
  srmAlert: {
    ids: ANALYSIS_FIXTURE_IDS.srmAlert,
    startedAt: new Date('2026-12-03T03:00:00.000Z'),
    finishedAt: new Date('2026-12-03T03:05:00.000Z'),
    dataThrough: new Date('2026-12-03T00:00:00.000Z'),
    results: winnerResults,
    srm: srmCheckSchema.parse({
      observed: { 'one-page': CONTROL_USERS, 'multi-step': 14_200 },
      expected: { 'one-page': 14_600, 'multi-step': 14_600 },
      pValue: 0.0000027,
      excludedUsers: 0,
    }),
  },
} as const satisfies Record<AnalysisFixtureScenario, AnalysisFixture>;

function metricId(key: string): string {
  const id = new Map<string, string>(Object.entries(SEED_IDS.metrics)).get(key);
  if (id === undefined) throw new Error(`analysis fixture: unknown metric "${key}"`);
  return id;
}

/**
 * Inserts a `succeeded` analysis run of checkout-layout in development with fixed results and
 * SRM check. Touches only `analysis_runs`, `experiment_results` and `srm_checks`; idempotent.
 * Returns the analysis run id.
 */
export async function insertAnalysisFixture(
  db: Database,
  scenario: AnalysisFixtureScenario,
): Promise<string> {
  const fixture: AnalysisFixture = analysisFixtures[scenario];
  const environmentId = SEED_IDS.environments.development;
  const experimentId = checkoutLayoutExperiment.id;
  const resultIds = new Map<string, string>(Object.entries(fixture.ids.results));

  await db.transaction(async (tx) => {
    await tx
      .insert(analysisRuns)
      .values({
        id: fixture.ids.analysisRun,
        environmentId,
        startedAt: fixture.startedAt,
        finishedAt: fixture.finishedAt,
        status: 'succeeded',
        dataThrough: fixture.dataThrough,
      })
      .onConflictDoNothing();
    await tx
      .insert(experimentResults)
      .values(
        fixture.results.map(({ metricKey, ...row }) => {
          const id = resultIds.get(`${metricKey}:${row.variantKey}`);
          if (id === undefined) throw new Error(`analysis fixture: no id for ${metricKey}`);
          return {
            ...row,
            id,
            analysisRunId: fixture.ids.analysisRun,
            experimentId,
            environmentId,
            metricId: metricId(metricKey),
          };
        }),
      )
      .onConflictDoNothing();
    await tx
      .insert(srmChecks)
      .values({
        id: fixture.ids.srmCheck,
        analysisRunId: fixture.ids.analysisRun,
        experimentId,
        environmentId,
        ...fixture.srm,
      })
      .onConflictDoNothing();
  });
  return fixture.ids.analysisRun;
}
