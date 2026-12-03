import { auditLog } from '@lever/db';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import {
  getExperimentSetup,
  setExperimentMetrics,
  setExperimentPlan,
} from '@/server/experiment-metrics';
import { createExperiment, transitionExperiment } from '@/server/experiments';
import { createMetric } from '@/server/metrics';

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
let sequence = 0;

const variants = [
  { key: 'control', weightBps: 5_000, isControl: true },
  { key: 'treatment', weightBps: 5_000, isControl: false },
];

beforeAll(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
  for (let i = 0; i < 14; i += 1) {
    await createMetric(project.admin, ref, {
      key: `m${i}`,
      name: `Metric ${i}`,
      type: 'conversion',
      eventName: 'order_completed',
      direction: 'increase',
    });
  }
});

async function create() {
  sequence += 1;
  return createExperiment(project.admin, ref, {
    key: `exp-${sequence}`,
    hypothesis: 'A hypothesis',
    variants,
    segmentKey: null,
  });
}

const entry = (i: number, role: 'primary' | 'secondary' | 'guardrail') => ({
  metricKey: `m${i}`,
  role,
});

describe('experiment metrics', () => {
  it('002/AC-4.2: exactly one primary, up to 10 secondary, any guardrails', async () => {
    const experiment = await create();
    const ok = [
      entry(0, 'primary'),
      ...Array.from({ length: 10 }, (_, i) => entry(i + 1, 'secondary')),
      entry(11, 'guardrail'),
      entry(12, 'guardrail'),
      entry(13, 'guardrail'),
    ];
    await setExperimentMetrics(project.admin, ref, experiment.id, { metrics: ok });
    const setup = await getExperimentSetup(project.admin, ref, experiment.id);
    expect(setup.metrics).toHaveLength(14);
    expect(setup.metrics[0]?.role).toBe('primary');

    const reject = (metrics: unknown[]) =>
      expect(
        setExperimentMetrics(project.admin, ref, experiment.id, { metrics }),
      ).rejects.toBeInstanceOf(ZodError);
    await reject([]);
    await reject([entry(0, 'primary'), entry(1, 'primary')]);
    await reject([entry(0, 'secondary')]);
    await reject([
      entry(0, 'primary'),
      ...Array.from({ length: 11 }, (_, i) => entry(i + 1, 'secondary')),
    ]);
    await reject([entry(0, 'primary'), entry(0, 'guardrail')]);
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).metrics).toHaveLength(14);
  });

  it('002/AC-4.3: metrics and roles cannot change while running', async () => {
    const experiment = await create();
    await setExperimentMetrics(project.admin, ref, experiment.id, {
      metrics: [entry(0, 'primary')],
    });
    await transitionExperiment(project.admin, ref, experiment.id, {
      environment: 'production',
      to: 'running',
    });
    // Running in only one environment is enough to lock.
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).locked).toBe(true);
    await expectCode(
      setExperimentMetrics(project.admin, ref, experiment.id, {
        metrics: [entry(1, 'primary')],
      }),
      'conflict',
    );
    await expectCode(
      setExperimentPlan(project.admin, ref, experiment.id, {
        plannedSampleSize: 100,
        mde: null,
        alpha: 0.05,
        power: 0.8,
      }),
      'conflict',
    );
    const setup = await getExperimentSetup(project.admin, ref, experiment.id);
    expect(setup.metrics.map((row) => row.metric.key)).toEqual(['m0']);
    expect(setup.plan.plannedSampleSize).toBeNull();
  });

  it('002/AC-4.3: metrics and plan cannot change on a completed experiment', async () => {
    const experiment = await create();
    await setExperimentMetrics(project.admin, ref, experiment.id, {
      metrics: [entry(0, 'primary')],
    });
    await transitionExperiment(project.admin, ref, experiment.id, {
      environment: 'production',
      to: 'running',
    });
    await transitionExperiment(project.admin, ref, experiment.id, {
      environment: 'production',
      to: 'completed',
    });
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).locked).toBe(false);
    await expectCode(
      setExperimentMetrics(project.admin, ref, experiment.id, {
        metrics: [entry(1, 'primary')],
      }),
      'conflict',
    );
    await expectCode(
      setExperimentPlan(project.admin, ref, experiment.id, {
        plannedSampleSize: 100,
        mde: null,
        alpha: 0.05,
        power: 0.8,
      }),
      'conflict',
    );
    const setup = await getExperimentSetup(project.admin, ref, experiment.id);
    expect(setup.metrics.map((row) => row.metric.key)).toEqual(['m0']);
    expect(setup.plan.plannedSampleSize).toBeNull();
  });

  it('002/AC-4.3: changes are allowed again when paused', async () => {
    const experiment = await create();
    await setExperimentMetrics(project.admin, ref, experiment.id, {
      metrics: [entry(0, 'primary')],
    });
    await transitionExperiment(project.admin, ref, experiment.id, {
      environment: 'production',
      to: 'running',
    });
    await transitionExperiment(project.admin, ref, experiment.id, {
      environment: 'production',
      to: 'paused',
    });
    await setExperimentMetrics(project.admin, ref, experiment.id, {
      metrics: [entry(1, 'primary'), entry(2, 'guardrail')],
    });
    const setup = await getExperimentSetup(project.admin, ref, experiment.id);
    expect(setup.locked).toBe(false);
    expect(setup.metrics.map((row) => [row.metric.key, row.role])).toEqual([
      ['m1', 'primary'],
      ['m2', 'guardrail'],
    ]);
  });

  it('002/AC-5.4: the plan is saved on the experiment', async () => {
    const experiment = await create();
    const empty = await getExperimentSetup(project.admin, ref, experiment.id);
    expect(empty.plan).toEqual({ plannedSampleSize: null, mde: null, alpha: 0.05, power: 0.8 });

    const plan = {
      plannedSampleSize: 12_000,
      mde: { kind: 'relative', value: 0.05 },
      alpha: 0.01,
      power: 0.9,
    };
    await setExperimentPlan(project.admin, ref, experiment.id, plan);
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).plan).toEqual(plan);

    await setExperimentPlan(project.admin, ref, experiment.id, {
      plannedSampleSize: null,
      mde: null,
      alpha: 0.05,
      power: 0.8,
    });
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).plan).toEqual(empty.plan);
  });

  it('absurd plan values are validation errors, nothing is saved', async () => {
    const experiment = await create();
    const base = { plannedSampleSize: 100, mde: null, alpha: 0.05, power: 0.8 };
    for (const bad of [
      { ...base, alpha: 0.5 },
      { ...base, power: 0.2 },
      { ...base, plannedSampleSize: 0 },
      { ...base, mde: { kind: 'absolute', value: -1 } },
      { ...base, mde: { kind: 'absolute', value: Number.POSITIVE_INFINITY } },
    ]) {
      await expect(
        setExperimentPlan(project.admin, ref, experiment.id, bad),
      ).rejects.toBeInstanceOf(ZodError);
    }
    expect(
      (await getExperimentSetup(project.admin, ref, experiment.id)).plan.plannedSampleSize,
    ).toBeNull();
  });

  it('unknown metric key is a validation error', async () => {
    const experiment = await create();
    await expectCode(
      setExperimentMetrics(project.admin, ref, experiment.id, {
        metrics: [entry(0, 'primary'), { metricKey: 'ghost', role: 'secondary' }],
      }),
      'validation_failed',
    );
    expect((await getExperimentSetup(project.admin, ref, experiment.id)).metrics).toEqual([]);
  });

  it('audits changes on the experiment and requires the editor role', async () => {
    const experiment = await create();
    await setExperimentMetrics(project.admin, ref, experiment.id, {
      metrics: [entry(0, 'primary')],
    });
    await setExperimentPlan(project.admin, ref, experiment.id, {
      plannedSampleSize: 500,
      mde: null,
      alpha: 0.05,
      power: 0.8,
    });
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceType, 'experiment'), eq(auditLog.resourceId, experiment.id)));
    expect(rows.filter((row) => row.action === 'update')).toHaveLength(2);

    const viewer = await memberWith(project, 'viewer');
    await expectCode(
      setExperimentPlan(viewer, ref, experiment.id, {
        plannedSampleSize: 1,
        mde: null,
        alpha: 0.05,
        power: 0.8,
      }),
      'forbidden',
    );
    await expectCode(
      setExperimentMetrics(viewer, ref, experiment.id, { metrics: [entry(0, 'primary')] }),
      'forbidden',
    );
    await expect(getExperimentSetup(viewer, ref, experiment.id)).resolves.toBeDefined();
  });
});
