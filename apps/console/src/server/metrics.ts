import { experimentEnvironments, experimentMetrics, experiments, metrics } from '@lever/db';
import { metricInputSchema, type MetricInput } from '@lever/schemas';
import { and, asc, eq } from 'drizzle-orm';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext, Transaction } from './context';
import { DomainError, isUniqueViolation } from './errors';
import { runMutation } from './mutation';

export type Metric = typeof metrics.$inferSelect;

export async function listMetrics(ctx: ServiceContext, where: ProjectRef): Promise<Metric[]> {
  const access = await requireRole(ctx, where, 'viewer');
  return ctx.db
    .select()
    .from(metrics)
    .where(eq(metrics.projectId, access.projectId))
    .orderBy(asc(metrics.key));
}

export async function getMetric(
  ctx: ServiceContext,
  where: ProjectRef,
  metricId: string,
): Promise<Metric> {
  const access = await requireRole(ctx, where, 'viewer');
  const [metric] = await ctx.db
    .select()
    .from(metrics)
    .where(and(eq(metrics.id, metricId), eq(metrics.projectId, access.projectId)));
  if (metric === undefined) throw new DomainError('not_found', 'Métrica não encontrada');
  return metric;
}

/** Columns of a metric definition; fields the type does not use are stored as null. */
function metricColumns(data: MetricInput) {
  return {
    key: data.key,
    name: data.name,
    type: data.type,
    eventName: data.eventName,
    direction: data.direction,
    valueProperty: data.type === 'mean' ? data.valueProperty : null,
    denominatorEventName: data.type === 'ratio' ? data.denominatorEventName : null,
  };
}

function duplicateKey(data: MetricInput): DomainError {
  return new DomainError('conflict', `Já existe uma métrica com a chave "${data.key}"`);
}

export async function createMetric(ctx: ServiceContext, where: ProjectRef, input: unknown) {
  const data = metricInputSchema.parse(input);
  try {
    return await runMutation(ctx, where, 'editor', async (m) => {
      const [metric] = await m.tx
        .insert(metrics)
        .values({ projectId: m.access.projectId, ...metricColumns(data) })
        .returning();
      if (metric === undefined) throw new Error('metric was not inserted');
      m.audit({
        action: 'create',
        resourceType: 'metric',
        resourceId: metric.id,
        before: null,
        after: definitionOf(metric),
      });
      return metric;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicateKey(data);
    throw error;
  }
}

function definitionOf(metric: Metric) {
  return {
    key: metric.key,
    name: metric.name,
    type: metric.type,
    eventName: metric.eventName,
    direction: metric.direction,
    valueProperty: metric.valueProperty,
    denominatorEventName: metric.denominatorEventName,
  };
}

/**
 * Experiments that use this metric and run in at least one environment (002/AC-4.3). Reused by
 * every change that must wait until the experiment is paused.
 */
export async function runningExperimentsUsingMetric(
  db: Pick<Transaction, 'selectDistinct'>,
  metricId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ key: experiments.key })
    .from(experimentMetrics)
    .innerJoin(experiments, eq(experiments.id, experimentMetrics.experimentId))
    .innerJoin(experimentEnvironments, eq(experimentEnvironments.experimentId, experiments.id))
    .where(
      and(eq(experimentMetrics.metricId, metricId), eq(experimentEnvironments.status, 'running')),
    )
    .orderBy(asc(experiments.key));
  return rows.map((row) => row.key);
}

const LOCKED_FIELDS = [
  'type',
  'eventName',
  'valueProperty',
  'denominatorEventName',
  'direction',
] as const;

export async function updateMetric(
  ctx: ServiceContext,
  where: ProjectRef,
  metricId: string,
  input: unknown,
) {
  const data = metricInputSchema.parse(input);
  try {
    return await runMutation(ctx, where, 'editor', async (m) => {
      const [before] = await m.tx
        .select()
        .from(metrics)
        .where(and(eq(metrics.id, metricId), eq(metrics.projectId, m.access.projectId)));
      if (before === undefined) throw new DomainError('not_found', 'Métrica não encontrada');

      const next = metricColumns(data);
      const unchanged = (['key', 'name', ...LOCKED_FIELDS] as const).every(
        (field) => before[field] === next[field],
      );
      if (unchanged) return before;

      if (LOCKED_FIELDS.some((field) => before[field] !== next[field])) {
        // Same row lock as `loadForChange`: a concurrent start waits for this transaction (or
        // this check sees it already running), so the definition cannot change under it.
        await m.tx
          .select({ id: experiments.id })
          .from(experimentMetrics)
          .innerJoin(experiments, eq(experiments.id, experimentMetrics.experimentId))
          .where(eq(experimentMetrics.metricId, metricId))
          .orderBy(asc(experiments.id))
          .for('update', { of: experiments });
        const running = await runningExperimentsUsingMetric(m.tx, metricId);
        if (running.length > 0) {
          throw new DomainError(
            'conflict',
            `Métrica em experimento em execução: ${running.join(', ')}. Pause o experimento antes de alterar a definição`,
          );
        }
      }

      const [metric] = await m.tx
        .update(metrics)
        .set(next)
        .where(eq(metrics.id, metricId))
        .returning();
      if (metric === undefined) throw new Error('metric was not updated');
      m.audit({
        action: 'update',
        resourceType: 'metric',
        resourceId: metricId,
        before: definitionOf(before),
        after: definitionOf(metric),
      });
      return metric;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicateKey(data);
    throw error;
  }
}

/** A metric attached to an experiment cannot be deleted (002/AC-4.4); the error says where. */
export async function deleteMetric(ctx: ServiceContext, where: ProjectRef, metricId: string) {
  return runMutation(ctx, where, 'editor', async (m) => {
    const [before] = await m.tx
      .select()
      .from(metrics)
      .where(and(eq(metrics.id, metricId), eq(metrics.projectId, m.access.projectId)));
    if (before === undefined) throw new DomainError('not_found', 'Métrica não encontrada');

    const uses = await m.tx
      .select({ key: experiments.key })
      .from(experimentMetrics)
      .innerJoin(experiments, eq(experiments.id, experimentMetrics.experimentId))
      .where(eq(experimentMetrics.metricId, metricId));
    if (uses.length > 0) {
      const keys = uses.map((use) => `experimento ${use.key}`).join(', ');
      throw new DomainError('conflict', `Métrica em uso: ${keys}`);
    }

    await m.tx.delete(metrics).where(eq(metrics.id, metricId));
    m.audit({
      action: 'delete',
      resourceType: 'metric',
      resourceId: metricId,
      before: definitionOf(before),
      after: null,
    });
  });
}
