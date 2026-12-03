import { analysisRuns, environments, experimentResults, metrics, srmChecks } from '@lever/db';
import {
  GUARDRAIL_DEFAULT_ALPHA,
  resultsQuerySchema,
  SRM_P_VALUE_THRESHOLD,
  type EnvironmentKey,
  type ExperimentPlan,
  type MetricRole,
} from '@lever/schemas';
import { and, desc, eq, exists, inArray } from 'drizzle-orm';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext } from './context';
import { getExperimentSetup } from './experiment-metrics';
import { getExperiment } from './experiments';
import type { Metric } from './metrics';

/** A stored row of `experiment_results`. The console reads it; it never computes it. */
export type StoredResult = typeof experimentResults.$inferSelect;

export interface VariantRow {
  variantKey: string;
  users: number;
  value: number | null;
  deltaAbs: number | null;
  deltaRel: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  /** The unadjusted p-value, the one the guardrail decision uses (D3). */
  pValue: number | null;
  pValueAdjusted: number | null;
  significant: boolean;
  /** Null for the control or when the effect is unknown or zero. */
  desiredDirection: boolean | null;
  guardrailWorse: boolean;
}

export interface MetricRow {
  metric: Metric;
  /** The CUPED rows, shown first when they exist (002/AC-8.2). */
  adjusted: VariantRow[] | null;
  unadjusted: VariantRow[];
}

export interface ResultsView {
  environment: { key: EnvironmentKey; isTest: boolean };
  dataThrough: Date;
  /** Set when a run newer than the one shown has failed. */
  lastFailure?: Date;
  experimentKey: string;
  /** The key of the control variant, null when the experiment has none. */
  controlKey: string | null;
  /** False when no sample size is planned (002/AC-6.3): the page asks for the plan. */
  hasPlan: boolean;
  progress: number;
  plannedReached: boolean;
  srmAlert: boolean;
  excludedUsers: number;
  removedMetrics: MetricRow[];
  sections: { role: MetricRole; exploratory: boolean; metrics: MetricRow[] }[];
}

export interface EmptyResults {
  empty: true;
  environment: { key: EnvironmentKey; isTest: boolean };
  plan: ExperimentPlan;
  experimentKey: string;
  controlKey: string | null;
  lastFailure?: Date;
}

export interface ResultsViewInput {
  experiment: { key: string; variants: { key: string; isControl: boolean }[] };
  environment: EnvironmentKey;
  plan: ExperimentPlan;
  /** Metrics attached to the experiment now, with their role. */
  metrics: { metric: Metric; role: MetricRole }[];
  /** Metrics referenced by results but no longer attached to the experiment. */
  removed?: Metric[];
  results: StoredResult[];
  srm: { pValue: number; excludedUsers: number } | null;
  run: { dataThrough: Date; lastFailure?: Date };
}

const ROLES: MetricRole[] = ['primary', 'secondary', 'guardrail'];

/** A stored number that can be displayed; anything not finite becomes null. */
function finite(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? value : null;
}

function directionOf(metric: Metric, deltaAbs: number | null): boolean | null {
  if (deltaAbs === null || deltaAbs === 0) return null;
  return metric.direction === 'increase' ? deltaAbs > 0 : deltaAbs < 0;
}

interface RowRules {
  canBeSignificant: boolean;
  srmAlert: boolean;
  alpha: number;
  controlKey: string | null;
  controlUsers: number;
}

function variantRow(
  result: StoredResult,
  metric: Metric,
  role: MetricRole | null,
  rules: RowRules,
): VariantRow {
  const deltaAbs = finite(result.deltaAbs);
  const pValueAdjusted = finite(result.pValueAdjusted);
  const pValue = finite(result.pValue);
  const isControl = result.variantKey === rules.controlKey;
  // A comparison needs a control and users on both sides (Foco 2).
  const comparable =
    !isControl && rules.controlKey !== null && rules.controlUsers > 0 && result.users > 0;
  const desiredDirection = comparable ? directionOf(metric, deltaAbs) : null;

  return {
    variantKey: result.variantKey,
    users: result.users,
    value: finite(result.value),
    deltaAbs: isControl ? null : deltaAbs,
    deltaRel: isControl ? null : finite(result.deltaRel),
    ciLow: isControl ? null : finite(result.ciLow),
    ciHigh: isControl ? null : finite(result.ciHigh),
    pValue: isControl ? null : pValue,
    pValueAdjusted: isControl ? null : pValueAdjusted,
    significant:
      comparable &&
      rules.canBeSignificant &&
      pValueAdjusted !== null &&
      pValueAdjusted < rules.alpha,
    desiredDirection,
    // Flagged even before the planned size (002/AC-6.4); an SRM alert clears it (002/AC-7.2).
    guardrailWorse:
      comparable &&
      role === 'guardrail' &&
      !rules.srmAlert &&
      pValue !== null &&
      pValue < GUARDRAIL_DEFAULT_ALPHA &&
      desiredDirection === false,
  };
}

/**
 * Applies the display rules of D3 to numbers already stored by the analysis job. Pure: it
 * computes no statistic, it only compares stored values with thresholds.
 */
export function buildResultsView(input: ResultsViewInput): ResultsView {
  const { experiment, plan, results, srm } = input;
  const control = experiment.variants.find((variant) => variant.isControl) ?? null;

  // Users per variant: the largest count seen in any result row of that variant.
  const usersByVariant = new Map<string, number>();
  for (const result of results) {
    const users = Number.isFinite(result.users) ? result.users : 0;
    usersByVariant.set(
      result.variantKey,
      Math.max(usersByVariant.get(result.variantKey) ?? 0, users),
    );
  }
  const variantUsers = experiment.variants.map((variant) => usersByVariant.get(variant.key) ?? 0);
  const minUsers = variantUsers.length === 0 ? 0 : Math.min(...variantUsers);
  const planned = plan.plannedSampleSize;
  const progress = planned !== null && planned > 0 ? Math.min(minUsers / planned, 1) : 0;
  const plannedReached = planned !== null && planned > 0 && minUsers >= planned;
  const srmAlert = srm !== null && srm.pValue < SRM_P_VALUE_THRESHOLD;

  const controlKey = control?.key ?? null;
  const rules: RowRules = {
    canBeSignificant: plannedReached && !srmAlert,
    srmAlert,
    alpha: plan.alpha,
    controlKey,
    controlUsers: controlKey === null ? 0 : (usersByVariant.get(controlKey) ?? 0),
  };

  const variantOrder = (key: string) => {
    const index = experiment.variants.findIndex((variant) => variant.key === key);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  const metricRow = (metric: Metric, role: MetricRole | null): MetricRow => {
    const rows = results
      .filter((result) => result.metricId === metric.id)
      .sort((a, b) => variantOrder(a.variantKey) - variantOrder(b.variantKey));
    const toRow = (result: StoredResult) => variantRow(result, metric, role, rules);
    const adjusted = rows.filter((result) => result.cuped).map(toRow);
    return {
      metric,
      adjusted: adjusted.length > 0 ? adjusted : null,
      unadjusted: rows.filter((result) => !result.cuped).map(toRow),
    };
  };

  const attachedIds = new Set(input.metrics.map((entry) => entry.metric.id));
  const removedMetrics = (input.removed ?? [])
    .filter((metric) => !attachedIds.has(metric.id))
    .filter((metric) => results.some((result) => result.metricId === metric.id))
    .map((metric) => metricRow(metric, null));

  return {
    environment: { key: input.environment, isTest: input.environment === 'development' },
    experimentKey: experiment.key,
    controlKey,
    hasPlan: planned !== null && planned > 0,
    dataThrough: input.run.dataThrough,
    ...(input.run.lastFailure === undefined ? {} : { lastFailure: input.run.lastFailure }),
    progress,
    plannedReached,
    srmAlert,
    excludedUsers: srm?.excludedUsers ?? 0,
    removedMetrics,
    sections: ROLES.map((role) => ({
      role,
      exploratory: role === 'secondary',
      metrics: input.metrics
        .filter((entry) => entry.role === role)
        .map((entry) => metricRow(entry.metric, role)),
    })).filter((section) => section.metrics.length > 0),
  };
}

/**
 * Reads the latest succeeded analysis run of the chosen environment that has rows for this
 * experiment (D4), so a stopped experiment keeps showing its last results, and builds the view.
 * An unknown `env` falls back to `production` (002/AC-6.7).
 */
export async function getExperimentResults(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
  query: unknown,
): Promise<ResultsView | EmptyResults> {
  // The schema falls back to `production` for an unknown env, so this never throws.
  const requested = resultsQuerySchema.parse(query).env;
  const experiment = await getExperiment(ctx, where, experimentId);
  const setup = await getExperimentSetup(ctx, where, experimentId);
  const controlKey = experiment.variants.find((variant) => variant.isControl)?.key ?? null;
  const access = await requireRole(ctx, where, 'viewer');

  const environmentRows = await ctx.db
    .select({ id: environments.id, key: environments.key })
    .from(environments)
    .where(eq(environments.projectId, access.projectId));
  const chosen =
    environmentRows.find((row) => row.key === requested) ??
    environmentRows.find((row) => row.key === 'production');
  if (chosen === undefined) throw new Error('production environment is missing');
  const environment = { key: chosen.key, isTest: chosen.key === 'development' };

  const [succeeded] = await ctx.db
    .select()
    .from(analysisRuns)
    .where(
      and(
        eq(analysisRuns.environmentId, chosen.id),
        eq(analysisRuns.status, 'succeeded'),
        exists(
          ctx.db
            .select({ one: experimentResults.id })
            .from(experimentResults)
            .where(
              and(
                eq(experimentResults.analysisRunId, analysisRuns.id),
                eq(experimentResults.experimentId, experimentId),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(analysisRuns.startedAt))
    .limit(1);
  const [failed] = await ctx.db
    .select()
    .from(analysisRuns)
    .where(and(eq(analysisRuns.environmentId, chosen.id), eq(analysisRuns.status, 'failed')))
    .orderBy(desc(analysisRuns.startedAt))
    .limit(1);
  const lastFailure =
    failed !== undefined && (succeeded === undefined || failed.startedAt > succeeded.startedAt)
      ? (failed.finishedAt ?? failed.startedAt)
      : undefined;
  const failure = lastFailure === undefined ? {} : { lastFailure };

  if (succeeded === undefined) {
    return {
      empty: true,
      environment,
      plan: setup.plan,
      experimentKey: experiment.key,
      controlKey,
      ...failure,
    };
  }
  const results = await ctx.db
    .select()
    .from(experimentResults)
    .where(
      and(
        eq(experimentResults.analysisRunId, succeeded.id),
        eq(experimentResults.experimentId, experimentId),
      ),
    );
  if (results.length === 0) {
    return {
      empty: true,
      environment,
      plan: setup.plan,
      experimentKey: experiment.key,
      controlKey,
      ...failure,
    };
  }
  const [srm] = await ctx.db
    .select({ pValue: srmChecks.pValue, excludedUsers: srmChecks.excludedUsers })
    .from(srmChecks)
    .where(
      and(eq(srmChecks.analysisRunId, succeeded.id), eq(srmChecks.experimentId, experimentId)),
    );

  const attached = new Set(setup.metrics.map((entry) => entry.metric.id));
  const orphanIds = [...new Set(results.map((result) => result.metricId))].filter(
    (id) => !attached.has(id),
  );
  const removed =
    orphanIds.length === 0
      ? []
      : await ctx.db.select().from(metrics).where(inArray(metrics.id, orphanIds));

  return buildResultsView({
    experiment,
    environment: chosen.key,
    plan: setup.plan,
    metrics: setup.metrics,
    removed,
    results,
    srm: srm ?? null,
    run: { dataThrough: succeeded.dataThrough ?? succeeded.startedAt, ...failure },
  });
}
