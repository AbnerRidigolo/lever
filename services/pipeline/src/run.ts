import { spawn } from 'node:child_process';

import type { Logger } from 'pino';

/** Step names, in the order `pipeline:run` runs them (D9). */
export const PIPELINE_STEPS = [
  'audit-extract',
  'orders-etl',
  'load-bronze',
  'build-silver',
  'dbt-build',
  'features-sync',
  'analysis',
] as const;
export type PipelineStepName = (typeof PIPELINE_STEPS)[number];

/** A step that failed with a known process exit code (a Spark job or dbt). */
export class StepFailedError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
    this.name = 'StepFailedError';
  }
}

/** What a step reports; `skipped` marks a step that did not apply in this run. */
export interface StepOutcome {
  skipped?: boolean;
  detail?: Record<string, number | string | boolean>;
}

export type PipelineStep = () => Promise<StepOutcome>;
export type PipelineSteps = Record<PipelineStepName, PipelineStep>;

export interface StepReport {
  step: PipelineStepName;
  status: 'ok' | 'skipped' | 'failed';
  durationMs: number;
}

export interface PipelineRunResult {
  /** 0 on success, else the exit code of the failed step (1 when it had none). */
  exitCode: number;
  failedStep: PipelineStepName | null;
  steps: StepReport[];
}

export interface RunPipelineOptions {
  steps: PipelineSteps;
  logger: Logger;
  /** Monotonic clock in milliseconds; injectable for tests. */
  clock?: () => number;
}

/**
 * Runs the steps one after another, never two at once (the local Iceberg catalog is SQLite and
 * rejects concurrent commits), logs the duration of each one, and stops at the first failure with
 * that step's exit code. A `build-silver` failure leaves the silver stale, so the gold is not
 * rebuilt from it: the run stops before dbt and says so. A `dbt-build` failure stops the run
 * before `features-sync`, so features of a broken gold are never published (spec 003, FR-011).
 */
export async function runPipeline(options: RunPipelineOptions): Promise<PipelineRunResult> {
  const { steps, logger } = options;
  const clock = options.clock ?? (() => performance.now());
  const reports: StepReport[] = [];
  const started = clock();

  for (const step of PIPELINE_STEPS) {
    const begin = clock();
    try {
      const outcome = await steps[step]();
      const durationMs = Math.round(clock() - begin);
      const status = outcome.skipped === true ? 'skipped' : 'ok';
      reports.push({ step, status, durationMs });
      logger.info({ step, status, durationMs, ...outcome.detail }, `pipeline step ${status}`);
    } catch (error) {
      const durationMs = Math.round(clock() - begin);
      const exitCode =
        error instanceof StepFailedError && error.exitCode !== 0 ? error.exitCode : 1;
      reports.push({ step, status: 'failed', durationMs });
      logger.error(
        { step, status: 'failed', durationMs, exitCode, err: error },
        'pipeline step failed',
      );
      if (step === 'build-silver') {
        logger.error(
          { step, skipped: ['dbt-build', 'features-sync', 'analysis'] },
          'silver stale: build_silver failed, the gold was not rebuilt',
        );
      }
      logger.error(
        { failedStep: step, exitCode, durationMs: Math.round(clock() - started) },
        'pipeline failed',
      );
      return { exitCode, failedStep: step, steps: reports };
    }
  }

  logger.info({ durationMs: Math.round(clock() - started) }, 'pipeline finished');
  return { exitCode: 0, failedStep: null, steps: reports };
}

export interface DrainResult {
  batches: number;
  items: number;
  /** True when the bound stopped the loop with work possibly left for the next run. */
  bounded: boolean;
}

/**
 * Calls `batch` until it returns fewer than `batchSize` items (the backlog is drained) or
 * `maxBatches` calls were made.
 */
export async function drain(
  batch: () => Promise<number>,
  batchSize: number,
  maxBatches: number,
): Promise<DrainResult> {
  let items = 0;
  for (let batches = 1; batches <= maxBatches; batches += 1) {
    const n = await batch();
    items += n;
    if (n < batchSize) return { batches, items, bounded: false };
  }
  return { batches: maxBatches, items, bounded: true };
}

/** Runs a command with inherited stdio; resolves on exit 0, else rejects with its exit code. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<void>;

export const runCommand: CommandRunner = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new StepFailedError(
            `${command} ${args.join(' ')} exited with ${code ?? signal ?? 'unknown'}`,
            code ?? 1,
          ),
        );
    });
  });

const COMPOSE = ['compose', '--profile', 'lakehouse', 'run', '--rm'] as const;

/** `docker compose` arguments of a Spark job of `data/spark/lever_spark`. */
export function sparkJobArgs(job: 'load_bronze' | 'build_silver'): string[] {
  return [...COMPOSE, 'spark', 'lake-submit', `/opt/lever/spark/lever_spark/${job}.py`];
}

/** `docker compose` arguments of `dbt build` (models and tests; stops at the first failure). */
export function dbtBuildArgs(): string[] {
  return [...COMPOSE, 'dbt', 'build'];
}

/** A step that runs `docker <args>` from `cwd`; the runner is injectable for tests. */
export function dockerStep(
  args: readonly string[],
  cwd: string,
  runner: CommandRunner = runCommand,
): PipelineStep {
  return async () => {
    await runner('docker', args, cwd);
    return {};
  };
}
