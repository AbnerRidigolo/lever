import { DEFAULT_ALPHA, GUARDRAIL_DEFAULT_ALPHA, SRM_P_VALUE_THRESHOLD } from '@lever/schemas';
import { and, count, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  agentRuns,
  analysisRuns,
  experimentMetrics,
  experimentResults,
  experiments,
  metrics,
  srmChecks,
} from '../src/schema/index.js';
import {
  ANALYSIS_FIXTURE_IDS,
  analysisFixtures,
  insertAnalysisFixture,
  SEED_IDS,
  seed,
} from '../src/seed/index.js';
import { useTestDb } from './helpers.js';

const db = useTestDb();

beforeAll(async () => {
  await seed(db);
}, 120_000);

async function resultsOf(analysisRunId: string) {
  return db
    .select({
      metricKey: metrics.key,
      role: experimentMetrics.role,
      direction: metrics.direction,
      variantKey: experimentResults.variantKey,
      deltaAbs: experimentResults.deltaAbs,
      deltaRel: experimentResults.deltaRel,
      pValue: experimentResults.pValue,
      pValueAdjusted: experimentResults.pValueAdjusted,
    })
    .from(experimentResults)
    .innerJoin(metrics, eq(metrics.id, experimentResults.metricId))
    .innerJoin(
      experimentMetrics,
      and(
        eq(experimentMetrics.metricId, experimentResults.metricId),
        eq(experimentMetrics.experimentId, experimentResults.experimentId),
      ),
    )
    .where(eq(experimentResults.analysisRunId, analysisRunId));
}

describe('analysis fixtures', () => {
  it('004/AC-1.1: the seed creates a succeeded analysis run for checkout-layout in development', async () => {
    const [latest] = await db
      .select()
      .from(analysisRuns)
      .where(
        and(
          eq(analysisRuns.environmentId, SEED_IDS.environments.development),
          eq(analysisRuns.status, 'succeeded'),
        ),
      )
      .orderBy(desc(analysisRuns.startedAt))
      .limit(1);
    expect(latest?.id).toBeDefined();
    const runIds = await db
      .select({ id: analysisRuns.id })
      .from(analysisRuns)
      .where(eq(analysisRuns.environmentId, SEED_IDS.environments.development));
    expect(runIds.map((row) => row.id)).toContain(ANALYSIS_FIXTURE_IDS.clearWinner.analysisRun);

    const results = await db
      .select({ experimentId: experimentResults.experimentId })
      .from(experimentResults)
      .where(eq(experimentResults.analysisRunId, ANALYSIS_FIXTURE_IDS.clearWinner.analysisRun));
    expect(results).toHaveLength(8);
    expect(new Set(results.map((row) => row.experimentId))).toEqual(
      new Set([SEED_IDS.checkoutLayoutExperiment]),
    );
    // Production has no analysis run: the 409 path of 004/AC-1.5 stays reachable.
    const production = await db
      .select({ n: count() })
      .from(analysisRuns)
      .where(eq(analysisRuns.environmentId, SEED_IDS.environments.production));
    expect(production[0]?.n).toBe(0);
  });

  it('004/AC-1.4: clearWinner has the primary metric with p_value_adjusted below alpha and control effects null', async () => {
    const rows = await resultsOf(ANALYSIS_FIXTURE_IDS.clearWinner.analysisRun);
    const [experiment] = await db
      .select({ alpha: experiments.alpha })
      .from(experiments)
      .where(eq(experiments.id, SEED_IDS.checkoutLayoutExperiment));
    expect(experiment?.alpha).toBe(DEFAULT_ALPHA);

    const primary = rows.find((row) => row.role === 'primary' && row.variantKey === 'multi-step');
    expect(primary?.metricKey).toBe('checkout-conversion');
    expect(primary?.pValueAdjusted).toBeLessThan(DEFAULT_ALPHA);
    expect(primary?.deltaAbs).toBeGreaterThan(0);

    for (const row of rows.filter((r) => r.variantKey === 'one-page')) {
      expect([row.deltaAbs, row.deltaRel, row.pValue, row.pValueAdjusted], row.metricKey).toEqual([
        null,
        null,
        null,
        null,
      ]);
    }
    const guardrail = rows.find(
      (row) => row.role === 'guardrail' && row.variantKey === 'multi-step',
    );
    expect(guardrail?.pValueAdjusted).toBeGreaterThanOrEqual(GUARDRAIL_DEFAULT_ALPHA);
    const [srm] = await db
      .select()
      .from(srmChecks)
      .where(eq(srmChecks.id, ANALYSIS_FIXTURE_IDS.clearWinner.srmCheck));
    expect(srm?.pValue).toBeGreaterThanOrEqual(SRM_P_VALUE_THRESHOLD);
  });

  it('004/AC-3.2: guardrailWorse marks a guardrail metric worsening with p_value_adjusted below alpha', async () => {
    const runId = await insertAnalysisFixture(db, 'guardrailWorse');
    const rows = await resultsOf(runId);
    const guardrail = rows.find(
      (row) => row.role === 'guardrail' && row.variantKey === 'multi-step',
    );
    expect(guardrail?.metricKey).toBe('checkout-error-rate');
    // Lower is better, so a positive delta is a worsening.
    expect(guardrail?.direction).toBe('decrease');
    expect(guardrail?.deltaAbs).toBeGreaterThan(0);
    expect(guardrail?.pValueAdjusted).toBeLessThan(GUARDRAIL_DEFAULT_ALPHA);
  });

  it('004/AC-3.6: srmAlert has an srm check below the threshold', async () => {
    const runId = await insertAnalysisFixture(db, 'srmAlert');
    const [srm] = await db.select().from(srmChecks).where(eq(srmChecks.analysisRunId, runId));
    expect(srm?.id).toBe(ANALYSIS_FIXTURE_IDS.srmAlert.srmCheck);
    expect(srm?.pValue).toBeLessThan(SRM_P_VALUE_THRESHOLD);
    expect(analysisFixtures.srmAlert.srm.pValue).toBe(srm?.pValue);
  });

  it('004/AC-1.1: fixtures insert only the analysis tables and are idempotent', async () => {
    const untouched = [experiments, metrics, experimentMetrics, agentRuns] as const;
    const touched = [analysisRuns, experimentResults, srmChecks] as const;
    const countAll = (
      tables: readonly (typeof untouched)[number][] | readonly (typeof touched)[number][],
    ) =>
      Promise.all(tables.map(async (table) => (await db.select({ n: count() }).from(table))[0]?.n));

    await insertAnalysisFixture(db, 'guardrailWorse');
    const before = { untouched: await countAll(untouched), touched: await countAll(touched) };
    for (const scenario of ['clearWinner', 'guardrailWorse', 'srmAlert'] as const) {
      await insertAnalysisFixture(db, scenario);
      await insertAnalysisFixture(db, scenario);
    }
    expect(await countAll(untouched)).toEqual(before.untouched);
    // srmAlert may be new here if the file runs alone; after it, nothing changes any more.
    const after = await countAll(touched);
    await insertAnalysisFixture(db, 'srmAlert');
    expect(await countAll(touched)).toEqual(after);
  });

  it('004/AC-1.1: seeding twice keeps the same analysis run count', async () => {
    const countRuns = async () => (await db.select({ n: count() }).from(analysisRuns))[0]?.n;
    const before = await countRuns();
    await seed(db);
    await seed(db);
    expect(await countRuns()).toBe(before);
  });
});
