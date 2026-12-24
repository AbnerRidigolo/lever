import { experimentMetrics, experiments, metrics } from '@lever/db';
import { and, eq } from 'drizzle-orm';

import type { ToolDefinition } from './tool.js';
import { effectUnit } from './units.js';

export interface ExperimentPlanData {
  /** Id for citations of source `experiment_plan`: the plan is part of the experiment. */
  planId: string;
  plannedSampleSize: number | null;
  mde: number | null;
  mdeKind: 'absolute' | 'relative' | null;
  alpha: number;
  power: number;
}

export const getExperimentPlan: ToolDefinition<ExperimentPlanData | null> = {
  description:
    'Reads the experiment plan: planned users per variant, minimum detectable effect and its kind, alpha and power. Cite with source experiment_plan and planId.',
  async read({ db, scope, ledger }) {
    const [row] = await db
      .select({
        planId: experiments.id,
        plannedSampleSize: experiments.plannedSampleSize,
        mde: experiments.mde,
        mdeKind: experiments.mdeKind,
        alpha: experiments.alpha,
        power: experiments.power,
      })
      .from(experiments)
      .where(
        and(eq(experiments.id, scope.experimentId), eq(experiments.projectId, scope.projectId)),
      );
    if (row === undefined) return null;

    // An absolute MDE is written in the unit of the primary metric.
    const [primary] = await db
      .select({ type: metrics.type })
      .from(experimentMetrics)
      .innerJoin(metrics, eq(metrics.id, experimentMetrics.metricId))
      .where(
        and(
          eq(experimentMetrics.experimentId, scope.experimentId),
          eq(experimentMetrics.role, 'primary'),
        ),
      );
    ledger.recordValues('experiment_plan', row.planId, {
      plannedSampleSize: { value: row.plannedSampleSize, unit: 'count' },
      mde: {
        value: row.mde,
        unit: row.mdeKind === 'relative' ? 'relative' : effectUnit(primary?.type ?? 'mean'),
      },
      alpha: { value: row.alpha, unit: 'proportion' },
      power: { value: row.power, unit: 'proportion' },
    });
    return row;
  },
};
