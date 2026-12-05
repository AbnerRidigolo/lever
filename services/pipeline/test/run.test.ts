import pino from 'pino';
import { describe, expect, it } from 'vitest';

import {
  PIPELINE_STEPS,
  StepFailedError,
  dbtBuildArgs,
  dockerStep,
  drain,
  runCommand,
  runPipeline,
  sparkJobArgs,
  type PipelineStepName,
  type PipelineSteps,
} from '../src/run.js';

interface LogLine {
  level: number;
  msg: string;
  step?: string;
  status?: string;
  durationMs?: number;
  exitCode?: number;
  failedStep?: string;
}

function capture() {
  const lines: LogLine[] = [];
  const logger = pino(
    { level: 'trace' },
    { write: (chunk: string) => lines.push(JSON.parse(chunk) as LogLine) },
  );
  return { logger, lines };
}

function recordingSteps(overrides: Partial<PipelineSteps> = {}) {
  const calls: PipelineStepName[] = [];
  const steps = Object.fromEntries(
    PIPELINE_STEPS.map((name) => [
      name,
      async () => {
        calls.push(name);
        const override = overrides[name];
        return override === undefined ? {} : override();
      },
    ]),
  ) as PipelineSteps;
  return { steps, calls };
}

/** Clock that advances 10 ms on every read. */
function tickingClock() {
  let t = 0;
  return () => (t += 10);
}

describe('runPipeline', () => {
  it('002/D9: runs every step in order and logs the duration of each', async () => {
    const { logger, lines } = capture();
    const { steps, calls } = recordingSteps({
      analysis: () => Promise.resolve({ skipped: true }),
    });

    const result = await runPipeline({ steps, logger, clock: tickingClock() });

    expect(calls).toEqual([
      'audit-extract',
      'orders-etl',
      'load-bronze',
      'build-silver',
      'dbt-build',
      'features-sync',
      'analysis',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.failedStep).toBeNull();
    expect(result.steps.map((s) => s.status)).toEqual([
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
      'skipped',
    ]);
    const stepLines = lines.filter((l) => l.step !== undefined);
    expect(stepLines).toHaveLength(7);
    for (const line of stepLines) expect(line.durationMs).toBe(10);
    expect(lines.at(-1)?.msg).toBe('pipeline finished');
  });

  it('002/D9: never starts a step before the previous one finished', async () => {
    let running = 0;
    let overlap = false;
    const slow = async () => {
      running += 1;
      if (running > 1) overlap = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return {};
    };
    const steps = Object.fromEntries(PIPELINE_STEPS.map((n) => [n, slow])) as PipelineSteps;
    await runPipeline({ steps, logger: capture().logger });
    expect(overlap).toBe(false);
  });

  it('002/D9: stops at the first failure with the exit code of that step', async () => {
    const { logger, lines } = capture();
    const { steps, calls } = recordingSteps({
      'load-bronze': () => Promise.reject(new StepFailedError('spark failed', 7)),
    });

    const result = await runPipeline({ steps, logger });

    expect(calls).toEqual(['audit-extract', 'orders-etl', 'load-bronze']);
    expect(result).toMatchObject({ exitCode: 7, failedStep: 'load-bronze' });
    expect(lines.find((l) => l.msg === 'pipeline step failed')).toMatchObject({
      step: 'load-bronze',
      exitCode: 7,
    });
  });

  it('002/D9: a failure without an exit code exits with 1', async () => {
    const { steps } = recordingSteps({
      'orders-etl': () => Promise.reject(new Error('lake unreachable')),
    });
    const result = await runPipeline({ steps, logger: capture().logger });
    expect(result).toMatchObject({ exitCode: 1, failedStep: 'orders-etl' });
  });

  it('002/D9: a build_silver failure marks the silver stale and never runs dbt', async () => {
    const { logger, lines } = capture();
    const { steps, calls } = recordingSteps({
      'build-silver': () => Promise.reject(new StepFailedError('spark failed', 3)),
    });

    const result = await runPipeline({ steps, logger });

    expect(calls).not.toContain('dbt-build');
    expect(calls).not.toContain('features-sync');
    expect(calls).not.toContain('analysis');
    expect(result.exitCode).toBe(3);
    expect(lines.some((l) => l.level >= 50 && l.msg.startsWith('silver stale'))).toBe(true);
  });
});

describe('features-sync in pipeline:run', () => {
  it('003/FR-011: pipeline:run runs features-sync after dbt-build and skips it when dbt fails', async () => {
    const ok = recordingSteps();
    await runPipeline({ steps: ok.steps, logger: capture().logger });
    const order = ok.calls;
    expect(order.indexOf('features-sync')).toBe(order.indexOf('dbt-build') + 1);
    expect(order.indexOf('analysis')).toBe(order.indexOf('features-sync') + 1);

    const broken = recordingSteps({
      'dbt-build': () => Promise.reject(new StepFailedError('dbt failed', 2)),
    });
    const result = await runPipeline({ steps: broken.steps, logger: capture().logger });
    expect(broken.calls).not.toContain('features-sync');
    expect(result).toMatchObject({ exitCode: 2, failedStep: 'dbt-build' });
  });
});

describe('drain', () => {
  it('002/D9: repeats the batch until the backlog is drained', async () => {
    const sizes = [10, 10, 4];
    const result = await drain(() => Promise.resolve(sizes.shift() ?? 0), 10, 100);
    expect(result).toEqual({ batches: 3, items: 24, bounded: false });
  });

  it('002/D9: stops after one empty batch', async () => {
    expect(await drain(() => Promise.resolve(0), 10, 100)).toEqual({
      batches: 1,
      items: 0,
      bounded: false,
    });
  });

  it('002/D9: stops at the bound when the backlog never drains', async () => {
    let calls = 0;
    const result = await drain(
      () => {
        calls += 1;
        return Promise.resolve(5);
      },
      5,
      3,
    );
    expect(calls).toBe(3);
    expect(result).toEqual({ batches: 3, items: 15, bounded: true });
  });
});

describe('commands', () => {
  it('002/D9: Spark jobs and dbt run through the lakehouse compose profile', () => {
    expect(sparkJobArgs('load_bronze')).toEqual([
      'compose',
      '--profile',
      'lakehouse',
      'run',
      '--rm',
      'spark',
      'lake-submit',
      '/opt/lever/spark/lever_spark/load_bronze.py',
    ]);
    expect(sparkJobArgs('build_silver').at(-1)).toBe(
      '/opt/lever/spark/lever_spark/build_silver.py',
    );
    expect(dbtBuildArgs()).toEqual([
      'compose',
      '--profile',
      'lakehouse',
      'run',
      '--rm',
      'dbt',
      'build',
    ]);
  });

  it('002/D9: runCommand resolves on exit 0 and rejects with the exit code otherwise', async () => {
    await expect(
      runCommand('node', ['-e', 'process.exit(0)'], process.cwd()),
    ).resolves.toBeUndefined();
    const failure = runCommand('node', ['-e', 'process.exit(4)'], process.cwd());
    await expect(failure).rejects.toBeInstanceOf(StepFailedError);
    await expect(failure).rejects.toMatchObject({ exitCode: 4 });
  });

  it('002/D9: a docker step passes its arguments to the injected runner', async () => {
    const seen: string[][] = [];
    const step = dockerStep(dbtBuildArgs(), '/repo', (command, args, cwd) => {
      seen.push([command, ...args, cwd]);
      return Promise.resolve();
    });
    expect(await step()).toEqual({});
    expect(seen).toEqual([['docker', ...dbtBuildArgs(), '/repo']]);
  });

  it('002/D9: runCommand rejects when the command cannot start', async () => {
    await expect(runCommand('lever-no-such-command', [], process.cwd())).rejects.toThrow();
  });
});
