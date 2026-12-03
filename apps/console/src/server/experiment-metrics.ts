import { experimentEnvironments, experimentMetrics, experiments, metrics } from '@lever/db';
import {
  experimentMetricsInputSchema,
  experimentPlanInputSchema,
  type ExperimentPlan,
  type ExperimentStatus,
  type MetricRole,
} from '@lever/schemas';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { requireRole, type ProjectRef } from './authz';
import { DomainError } from './errors';
import { isRunningAnywhere, loadForChange } from './experiments';
import { runMutation } from './mutation';
import type { Metric } from './metrics';
import type { ServiceContext, Transaction } from './context';

export interface ExperimentSetup {
  metrics: { metric: Metric; role: MetricRole }[];
  plan: ExperimentPlan;
  /** True while the experiment runs in any environment (002/AC-4.3). */
  locked: boolean;
}

const ROLE_ORDER: Record<MetricRole, number> = { primary: 0, secondary: 1, guardrail: 2 };

type PlanColumns = Pick<
  typeof experiments.$inferSelect,
  'plannedSampleSize' | 'mdeKind' | 'mde' | 'alpha' | 'power'
>;

function planOf(row: PlanColumns): ExperimentPlan {
  return {
    plannedSampleSize: row.plannedSampleSize,
    mde: row.mdeKind !== null && row.mde !== null ? { kind: row.mdeKind, value: row.mde } : null,
    alpha: row.alpha,
    power: row.power,
  };
}

async function attachedMetrics(db: Pick<Transaction, 'select'>, experimentId: string) {
  const rows = await db
    .select({ metric: metrics, role: experimentMetrics.role })
    .from(experimentMetrics)
    .innerJoin(metrics, eq(metrics.id, experimentMetrics.metricId))
    .where(eq(experimentMetrics.experimentId, experimentId))
    .orderBy(asc(metrics.key));
  return rows.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
}

export async function getExperimentSetup(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
): Promise<ExperimentSetup> {
  const access = await requireRole(ctx, where, 'viewer');
  const [experiment] = await ctx.db
    .select()
    .from(experiments)
    .where(and(eq(experiments.id, experimentId), eq(experiments.projectId, access.projectId)));
  if (experiment === undefined) throw new DomainError('not_found', 'Experimento não encontrado');

  const states = await ctx.db
    .select({ status: experimentEnvironments.status })
    .from(experimentEnvironments)
    .where(eq(experimentEnvironments.experimentId, experimentId));
  return {
    metrics: await attachedMetrics(ctx.db, experimentId),
    plan: planOf(experiment),
    locked: isRunningAnywhere(states),
  };
}

function assertUnlocked(
  experiment: { status: ExperimentStatus },
  states: readonly { status: ExperimentStatus }[],
) {
  // A finished experiment keeps the definitions its results were read with.
  if (experiment.status === 'completed') {
    throw new DomainError('conflict', 'Um experimento concluído não pode ser alterado');
  }
  if (isRunningAnywhere(states)) {
    throw new DomainError(
      'conflict',
      'Pause o experimento em todos os ambientes antes de alterar métricas, papéis ou plano',
    );
  }
}

/** Replaces the metrics of an experiment (002/AC-4.2). Refused while it runs (002/AC-4.3). */
export async function setExperimentMetrics(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
  input: unknown,
) {
  const data = experimentMetricsInputSchema.parse(input);
  return runMutation(ctx, where, 'editor', async (m) => {
    const { experiment, states } = await loadForChange(m.tx, m.access.projectId, experimentId);
    assertUnlocked(experiment, states);

    const keys = data.metrics.map((entry) => entry.metricKey);
    const found =
      keys.length === 0
        ? []
        : await m.tx
            .select({ id: metrics.id, key: metrics.key })
            .from(metrics)
            .where(and(eq(metrics.projectId, m.access.projectId), inArray(metrics.key, keys)));
    const idByKey = new Map(found.map((metric) => [metric.key, metric.id]));
    const unknown = data.metrics.flatMap((entry, index) =>
      idByKey.has(entry.metricKey)
        ? []
        : [
            {
              path: `metrics.${index}.metricKey`,
              message: `Métrica "${entry.metricKey}" não existe`,
            },
          ],
    );
    if (unknown.length > 0) {
      throw new DomainError('validation_failed', 'Métrica desconhecida', unknown);
    }

    const before = (await attachedMetrics(m.tx, experimentId)).map((row) => ({
      metricKey: row.metric.key,
      role: row.role,
    }));
    await m.tx.delete(experimentMetrics).where(eq(experimentMetrics.experimentId, experimentId));
    await m.tx.insert(experimentMetrics).values(
      data.metrics.map((entry) => {
        const metricId = idByKey.get(entry.metricKey);
        if (metricId === undefined) throw new Error('metric id was not resolved');
        return { experimentId, metricId, role: entry.role };
      }),
    );
    m.audit({
      action: 'update',
      resourceType: 'experiment',
      resourceId: experimentId,
      before: { metrics: before },
      after: { metrics: data.metrics },
    });
  });
}

/** Saves the sample-size plan of an experiment (002/AC-5.4). Refused while it runs. */
export async function setExperimentPlan(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
  input: unknown,
) {
  const plan = experimentPlanInputSchema.parse(input);
  return runMutation(ctx, where, 'editor', async (m) => {
    const { experiment, states } = await loadForChange(m.tx, m.access.projectId, experimentId);
    assertUnlocked(experiment, states);

    await m.tx
      .update(experiments)
      .set({
        plannedSampleSize: plan.plannedSampleSize,
        mdeKind: plan.mde?.kind ?? null,
        mde: plan.mde?.value ?? null,
        alpha: plan.alpha,
        power: plan.power,
      })
      .where(eq(experiments.id, experimentId));
    m.audit({
      action: 'update',
      resourceType: 'experiment',
      resourceId: experimentId,
      before: { plan: planOf(experiment) },
      after: { plan },
    });
  });
}
