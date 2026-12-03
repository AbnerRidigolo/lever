import { auditLog, experimentEnvironments, experimentMetrics, experiments } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { createExperiment, transitionExperiment } from '@/server/experiments';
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

  it('002/AC-4.4: audit entries carry the before and after definitions', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'contents' });
    await updateMetric(project.admin, ref, metric.id, {
      ...conversion,
      key: 'contents',
      name: 'Changed',
    });
    await deleteMetric(project.admin, ref, metric.id);
    const [created, updated, deleted] = await auditOf(metric.id);
    const definition = (name: string) => ({
      key: 'contents',
      name,
      type: 'conversion',
      eventName: 'order_completed',
      direction: 'increase',
      valueProperty: null,
      denominatorEventName: null,
    });
    expect(created?.before).toBeNull();
    expect(created?.after).toEqual(definition('Checkout rate'));
    expect(updated?.before).toEqual(definition('Checkout rate'));
    expect(updated?.after).toEqual(definition('Changed'));
    expect(deleted?.before).toEqual(definition('Changed'));
    expect(deleted?.after).toBeNull();
  });

  it('an update that changes nothing writes no audit entry', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'no-change' });
    await updateMetric(project.admin, ref, metric.id, { ...conversion, key: 'no-change' });
    expect((await auditOf(metric.id)).map((entry) => entry.action)).toEqual(['create']);
  });

  it('update and delete of an unknown metric are not_found', async () => {
    const id = crypto.randomUUID();
    await expectCode(updateMetric(project.admin, ref, id, conversion), 'not_found');
    await expectCode(deleteMetric(project.admin, ref, id), 'not_found');
  });

  it('viewer cannot update or delete a metric', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'viewer-target' });
    const viewer = await memberWith(project, 'viewer');
    await expectCode(
      updateMetric(viewer, ref, metric.id, { ...conversion, key: 'viewer-target', name: 'X' }),
      'forbidden',
    );
    await expectCode(deleteMetric(viewer, ref, metric.id), 'forbidden');
  });

  it('the same key is allowed in another project', async () => {
    const other = await createTestProject(db);
    const created = await createMetric(other.admin, { projectId: other.projectId }, conversion);
    expect(created.key).toBe(conversion.key);
  });

  describe('while an experiment runs', () => {
    async function runningMetric(key: string) {
      const metric = await createMetric(project.admin, ref, { ...conversion, key });
      const experiment = await createExperiment(project.admin, ref, {
        key: `running-${key}`,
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
      await transitionExperiment(project.admin, ref, experiment.id, {
        environment: 'production',
        to: 'running',
      });
      return { metric, experiment };
    }

    it('002/AC-4.3: definition fields of a metric used by a running experiment cannot change', async () => {
      const { metric, experiment } = await runningMetric('locked');
      const base = { ...conversion, key: 'locked' };
      for (const change of [
        { eventName: 'page_viewed' },
        { direction: 'decrease' },
        { type: 'mean', valueProperty: 'total' },
        { type: 'ratio', denominatorEventName: 'page_viewed' },
      ]) {
        await expectCode(
          updateMetric(project.admin, ref, metric.id, { ...base, ...change }),
          'conflict',
        );
      }
      expect((await getMetric(project.admin, ref, metric.id)).eventName).toBe('order_completed');

      await transitionExperiment(project.admin, ref, experiment.id, {
        environment: 'production',
        to: 'paused',
      });
      const updated = await updateMetric(project.admin, ref, metric.id, {
        ...base,
        direction: 'decrease',
      });
      expect(updated.direction).toBe('decrease');
    });

    it('002/AC-4.3: name and key stay editable while running', async () => {
      const { metric } = await runningMetric('editable');
      const updated = await updateMetric(project.admin, ref, metric.id, {
        ...conversion,
        key: 'editable-renamed',
        name: 'New name',
      });
      expect([updated.key, updated.name]).toEqual(['editable-renamed', 'New name']);
    });
  });

  it('002/AC-4.3: a definition change waits for a concurrent experiment start', async () => {
    const metric = await createMetric(project.admin, ref, { ...conversion, key: 'racing' });
    const experiment = await createExperiment(project.admin, ref, {
      key: 'racing-exp',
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

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // A start in flight: holds the experiment row lock like `transitionExperiment` does.
    const start = db.transaction(async (tx) => {
      await tx.select().from(experiments).where(eq(experiments.id, experiment.id)).for('update');
      locked();
      await held;
      await tx
        .update(experimentEnvironments)
        .set({ status: 'running' })
        .where(eq(experimentEnvironments.experimentId, experiment.id));
    });
    await lockTaken;

    let settled = false;
    const update = updateMetric(project.admin, ref, metric.id, {
      ...conversion,
      key: 'racing',
      direction: 'decrease',
    }).then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);

    release();
    await start;
    await update;
    expect((await getMetric(project.admin, ref, metric.id)).direction).toBe('increase');
  });
});
