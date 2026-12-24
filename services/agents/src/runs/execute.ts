import { BudgetExceededError } from '../budget/run-budget.js';
import type { Transaction } from '../budget/daily-budget.js';
import { describeError } from '../errors.js';
import { LlmError } from '../llm/types.js';
import { currentTraceId, withRunSpan } from '../tracing.js';
import type { RunContextDeps } from './run-context.js';
import type { AdmittedRun, RunEnding } from './run-store.js';

export type AbortCause = 'timeout' | 'interrupted' | 'client_disconnected';

/** Reason given to the signal of a run that has to stop. */
export class RunAbortedError extends Error {
  readonly reason: AbortCause;

  constructor(reason: AbortCause) {
    super(`Run aborted: ${reason}`);
    this.name = 'RunAbortedError';
    this.reason = reason;
  }
}

/** What a finished run writes besides `agent_runs`, in the same transaction. */
export interface WorkResult {
  ending: RunEnding;
  alongside?: (tx: Transaction) => Promise<void>;
}

/** Status and reason of a run whose work threw. */
export function endingOf(error: unknown): RunEnding {
  if (error instanceof BudgetExceededError) {
    return { status: 'budget_exceeded', failureReason: 'budget_exceeded' };
  }
  if (error instanceof RunAbortedError) return { status: 'failed', failureReason: error.reason };
  if (error instanceof LlmError) {
    return { status: 'failed', failureReason: `llm_${error.reason}` };
  }
  return { status: 'failed', failureReason: 'internal' };
}

/** Settles with `work`, or rejects as soon as the signal aborts, even if `work` ignores it. */
function untilAborted<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason instanceof Error ? signal.reason : new RunAbortedError('interrupted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    work()
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener('abort', onAbort);
      });
  });
}

/**
 * Runs the work of an admitted run and ends it, whatever happens (NFR-010): errors become a
 * status and a reason. Returns the ending that was stored, or null when the run had already been
 * ended by someone else.
 */
export function executeRun(
  deps: Pick<RunContextDeps, 'store' | 'logger'>,
  run: AdmittedRun,
  signal: AbortSignal,
  work: () => Promise<WorkResult>,
  onFailure?: (tx: Transaction) => Promise<void>,
): Promise<RunEnding | null> {
  const { store } = deps;
  const logger = deps.logger.child({ runId: run.id, kind: run.kind });

  const fail = async (error: unknown): Promise<RunEnding | null> => {
    const ending = endingOf(error);
    logger.warn({ reason: ending.failureReason, error: describeError(error) }, 'agent run failed');
    return (await store.finish(run.id, ending, onFailure)) ? ending : null;
  };

  return withRunSpan(run, async (span) => {
    let result: RunEnding | null;
    try {
      await store.attachTrace(run.id, currentTraceId());
      const { ending, alongside } = await untilAborted(work, signal);
      result = (await store.finish(run.id, ending, alongside)) ? ending : null;
    } catch (error) {
      result = await fail(error);
    }
    span.setAttribute('lever.run.status', result?.status ?? 'superseded');
    if (result === null) logger.warn('agent run had already ended; its result was dropped');
    return result;
  });
}
