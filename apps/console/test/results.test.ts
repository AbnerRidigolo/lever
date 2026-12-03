import { analysisRuns, experimentResults, srmChecks, type Database } from '@lever/db';
import { beforeAll, describe, expect, it } from 'vitest';

import { setExperimentMetrics, setExperimentPlan } from '@/server/experiment-metrics';
import { createExperiment } from '@/server/experiments';
import { createMetric, type Metric } from '@/server/metrics';
import { getExperimentResults, type ResultsView } from '@/server/results';

import { connectTestDb, createTestProject, environmentId, type TestProject } from './helpers';

const db: Database = connectTestDb();
let project: TestProject;
let ref: { projectId: string };
let conversion: Metric;
let sequence = 0;

beforeAll(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
  conversion = await createMetric(project.admin, ref, {
    key: 'conversion',
    name: 'Conversion',
    type: 'conversion',
    eventName: 'order_completed',
    direction: 'increase',
  });
});

async function newExperiment() {
  sequence += 1;
  const experiment = await createExperiment(project.admin, ref, {
    key: `results-${sequence}`,
    hypothesis: 'A hypothesis',
    variants: [
      { key: 'control', weightBps: 5_000, isControl: true },
      { key: 'treatment', weightBps: 5_000, isControl: false },
    ],
    segmentKey: null,
  });
  await setExperimentMetrics(project.admin, ref, experiment.id, {
    metrics: [{ metricKey: 'conversion', role: 'primary' }],
  });
  await setExperimentPlan(project.admin, ref, experiment.id, {
    plannedSampleSize: 1_000,
    mde: null,
    alpha: 0.05,
    power: 0.8,
  });
  return experiment;
}

async function insertRun(
  env: 'production' | 'development',
  status: 'succeeded' | 'failed',
  startedAt: Date,
  experimentId?: string,
  excludedUsers = 0,
) {
  const environment = await environmentId(db, project.projectId, env);
  const [run] = await db
    .insert(analysisRuns)
    .values({
      environmentId: environment,
      startedAt,
      finishedAt: new Date(startedAt.getTime() + 60_000),
      status,
      dataThrough: status === 'succeeded' ? new Date(startedAt.getTime() - 3_600_000) : null,
      error: status === 'failed' ? 'boom' : null,
    })
    .returning();
  if (run === undefined) throw new Error('run was not inserted');
  if (experimentId !== undefined && status === 'succeeded') {
    const base = {
      analysisRunId: run.id,
      experimentId,
      environmentId: environment,
      metricId: conversion.id,
      cuped: false,
      method: 'z_test_proportions' as const,
    };
    await db.insert(experimentResults).values([
      { ...base, variantKey: 'control', users: 1_200, value: 0.1 },
      {
        ...base,
        variantKey: 'treatment',
        users: 1_100,
        value: 0.12,
        deltaAbs: 0.02,
        deltaRel: 0.2,
        ciLow: 0.01,
        ciHigh: 0.03,
        pValue: 0.01,
        pValueAdjusted: 0.01,
      },
    ]);
    await db.insert(srmChecks).values({
      analysisRunId: run.id,
      experimentId,
      environmentId: environment,
      observed: { control: 1_200, treatment: 1_100 },
      expected: { control: 0.5, treatment: 0.5 },
      pValue: 0.3,
      excludedUsers,
    });
  }
  return run;
}

function asView(result: Awaited<ReturnType<typeof getExperimentResults>>): ResultsView {
  if ('empty' in result) throw new Error('expected results');
  return result;
}

describe('getExperimentResults', () => {
  it('002/AC-3.7: dataThrough comes from the latest succeeded run', async () => {
    const experiment = await newExperiment();
    await insertRun('production', 'succeeded', new Date('2030-01-01T10:00:00Z'), experiment.id);
    const latest = await insertRun(
      'production',
      'succeeded',
      new Date('2030-01-02T10:00:00Z'),
      experiment.id,
    );
    const view = asView(await getExperimentResults(project.admin, ref, experiment.id, {}));
    expect(view.dataThrough).toEqual(latest.dataThrough);
    expect(view.plannedReached).toBe(true);
    expect(view.sections[0]?.metrics[0]?.unadjusted[1]?.significant).toBe(true);
  });

  it('002/AC-6.6: excludedUsers comes from srm_checks', async () => {
    const experiment = await newExperiment();
    await insertRun('production', 'succeeded', new Date('2030-02-01T10:00:00Z'), experiment.id, 42);
    const view = asView(await getExperimentResults(project.admin, ref, experiment.id, {}));
    expect(view.excludedUsers).toBe(42);
  });

  it('002/AC-6.7: defaults to production and marks development as a test environment', async () => {
    const experiment = await newExperiment();
    await insertRun('development', 'succeeded', new Date('2035-03-01T10:00:00Z'), experiment.id);
    const byDefault = await getExperimentResults(project.admin, ref, experiment.id, {});
    expect(byDefault.environment).toEqual({ key: 'production', isTest: false });
    const unknown = await getExperimentResults(project.admin, ref, experiment.id, {
      env: 'staging',
    });
    expect(unknown.environment.key).toBe('production');
    const dev = asView(
      await getExperimentResults(project.admin, ref, experiment.id, { env: 'development' }),
    );
    expect(dev.environment).toEqual({ key: 'development', isTest: true });
  });

  it('a failed latest run falls back to the last succeeded one with lastFailure', async () => {
    const experiment = await newExperiment();
    const ok = await insertRun(
      'production',
      'succeeded',
      new Date('2031-01-01T10:00:00Z'),
      experiment.id,
    );
    const failed = await insertRun('production', 'failed', new Date('2031-01-02T10:00:00Z'));
    const view = asView(await getExperimentResults(project.admin, ref, experiment.id, {}));
    expect(view.dataThrough).toEqual(ok.dataThrough);
    expect(view.lastFailure).toEqual(failed.finishedAt);
  });

  it('002/AC-3.7: a newer run without this experiment still shows the previous results', async () => {
    const experiment = await newExperiment();
    const other = await newExperiment();
    const own = await insertRun(
      'production',
      'succeeded',
      new Date('2032-01-01T10:00:00Z'),
      experiment.id,
    );
    // The analysis job no longer writes rows for this experiment (it was stopped).
    await insertRun('production', 'succeeded', new Date('2032-01-02T10:00:00Z'), other.id);
    await insertRun('production', 'succeeded', new Date('2032-01-03T10:00:00Z'));
    const view = asView(await getExperimentResults(project.admin, ref, experiment.id, {}));
    expect(view.dataThrough).toEqual(own.dataThrough);
    expect(view.sections[0]?.metrics[0]?.unadjusted).toHaveLength(2);
  });

  it('002/AC-6.7: an invalid adjust keeps a valid env', async () => {
    const experiment = await newExperiment();
    await insertRun('development', 'succeeded', new Date('2041-03-01T10:00:00Z'), experiment.id);
    const view = asView(
      await getExperimentResults(project.admin, ref, experiment.id, {
        env: 'development',
        adjust: 'bogus',
      }),
    );
    expect(view.environment.key).toBe('development');
  });

  it('no run at all returns empty with the plan', async () => {
    const other = await createTestProject(db);
    const otherRef = { projectId: other.projectId };
    const experiment = await createExperiment(other.admin, otherRef, {
      key: 'lonely',
      hypothesis: 'A hypothesis',
      variants: [
        { key: 'control', weightBps: 5_000, isControl: true },
        { key: 'treatment', weightBps: 5_000, isControl: false },
      ],
      segmentKey: null,
    });
    const result = await getExperimentResults(other.admin, otherRef, experiment.id, {});
    expect(result).toMatchObject({
      empty: true,
      environment: { key: 'production', isTest: false },
      plan: { plannedSampleSize: null, alpha: 0.05 },
      controlKey: 'control',
    });
    expect('lastFailure' in result).toBe(false);
  });
});
