import { auditLog, experimentMetrics } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { createExperiment } from '@/server/experiments';
import { createMetric, deleteMetric, getMetric, listMetrics, updateMetric } from '@/server/metrics';

import {
  connectTestDb,
  createTestProject,
  expectCode,
  memberWith,
  type TestProject,
} from './helpers';

const db = connectTestDb();
let project: TestProject;
let ref: { projectId: string };

beforeAll(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
});

const conversion = {
  key: 'checkout-rate',
  name: 'Checkout rate',
  type: 'conversion',
  eventName: 'order_completed',
  direction: 'increase',
};

async function auditOf(resourceId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resourceType, 'metric'), eq(auditLog.resourceId, resourceId)))
    .orderBy(asc(auditLog.createdAt));
}

describe('metric catalog', () => {
  it('002/AC-4.1: creates conversion, mean and ratio metrics with their own fields', async () => {
    const a = await createMetric(project.admin, ref, conversion);
    const b = await createMetric(project.admin, ref, {
      key: 'avg-order',
      name: 'Average order',
      type: 'mean',
      eventName: 'order_completed',
      valueProperty: 'total',
      direction: 'increase',
    });
    const c = await createMetric(project.admin, ref, {
      key: 'refund-share',
      name: 'Refund share',
      type: 'ratio',
      eventName: 'refund_requested',
      denominatorEventName: 'order_completed',
      direction: 'decrease',
    });
    expect([a.valueProperty, a.denominatorEventName]).toEqual([null, null]);
    expect([b.valueProperty, b.denominatorEventName]).toEqual(['total', null]);
    expect([c.valueProperty, c.denominatorEventName]).toEqual([null, 'order_completed']);

    const listed = await listMetrics(project.admin, ref);
    expect(listed.map((metric) => metric.key)).toEqual([
      'avg-order',
      'checkout-rate',
      'refund-share',
    ]);
    expect((await getMetric(project.admin, ref, b.id)).key).toBe('avg-order');
    await expectCode(getMetric(project.admin, ref, crypto.randomUUID()), 'not_found');
  });

  it('002/AC-4.1: rejects a mean metric without valueProperty', async () => {
    await expect(
      createMetric(project.admin, ref, {
        key: 'no-value',
        name: 'No value',
        type: 'mean',
        eventName: 'order_completed',
        direction: 'increase',
      }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('002/AC-4.4: create, update and delete write audit entries with resourceType metric', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'audited' });
    const updated = await updateMetric(project.admin, ref, metric.id, {
      ...conversion,
      key: 'audited',
      name: 'Renamed',
    });
    expect(updated.name).toBe('Renamed');
    await deleteMetric(project.admin, ref, metric.id);

    const entries = await auditOf(metric.id);
    expect(entries.map((entry) => entry.action)).toEqual(['create', 'update', 'delete']);
    expect(entries.every((entry) => entry.actorId === project.admin.userId)).toBe(true);
  });

  it('002/AC-4.4: a metric used by an experiment cannot be deleted', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'in-use' });
    const experiment = await createExperiment(project.admin, ref, {
      key: 'uses-metric',
      hypothesis: 'A hypothesis',
      variants: [
        { key: 'a', weightBps: 5_000, isControl: true },
        { key: 'b', weightBps: 5_000, isControl: false },
      ],
      segmentKey: null,
    });
    await db
      .insert(experimentMetrics)
      .values({ experimentId: experiment.id, metricId: metric.id, role: 'primary' });

    await expectCode(deleteMetric(project.admin, ref, metric.id), 'conflict');
    expect(await getMetric(project.admin, ref, metric.id)).toBeDefined();
    expect((await auditOf(metric.id)).map((entry) => entry.action)).toEqual(['create']);
  });

  it('duplicate key in the same project is a conflict', async () => {
    await createMetric(project.admin, ref, { ...conversion, key: 'dup' });
    await expectCode(createMetric(project.admin, ref, { ...conversion, key: 'dup' }), 'conflict');
    const other = await createMetric(project.admin, ref, { ...conversion, key: 'other' });
    await expectCode(
      updateMetric(project.admin, ref, other.id, { ...conversion, key: 'dup' }),
      'conflict',
    );
  });

  it('viewer cannot create a metric', async () => {
    const viewer = await memberWith(project, 'viewer');
    await expectCode(createMetric(viewer, ref, { ...conversion, key: 'by-viewer' }), 'forbidden');
    expect((await listMetrics(viewer, ref)).length).toBeGreaterThan(0);
  });
});
