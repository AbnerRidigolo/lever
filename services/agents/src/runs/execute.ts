import { BudgetExceededError } from '../budget/run-budget.js';
import type { Transaction } from '../budget/daily-budget.js';
import { describeError } from '../errors.js';
import { LlmError } from '../llm/types.js';
import { currentTraceId, withRunSpan } from '../tracing.js';
import type { BaseRunContext, RunContextDeps } from './run-context.js';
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
    // The run did not spend its tokens: the provider did not answer.
    if (error.lostCall !== undefined) return endingOf(error.lostCall);
    return { status: 'budget_exceeded', failureReason: 'budget_exceeded' };
  }
  if (error instanceof RunAbortedError) return { status: 'failed', failureReason: error.reason };
  if (error instanceof LlmError) {
    return { status: 'failed', failureReason: `llm_${error.reason}` };
  }
  return { status: 'failed', failureReason: 'internal' };
}

/** Ending of a run whose graph returned a text that the verifier of the core rejects. */
export function groundingFailed(context: BaseRunContext): WorkResult {
  context.logger.warn('the graph returned a text that fails the grounding check');
  return { ending: { status: 'failed', failureReason: 'grounding_failed' } };
}

const abortErrorOf = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new RunAbortedError('interrupted');

/** A call, so the compiler does not remember the answer across an `await`. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

export interface RunSignals {
  /** Tells the work to stop: deadline, shutdown or a client that left. */
  signal: AbortSignal;
  /** Aborted when the process is about to exit and cannot wait for the work any more. */
  giveUp?: AbortSignal;
  /** Called at the abort, before the work settles, with the ending the run is going to have. */
  onAborted?: (ending: RunEnding) => void;
}

/**
 * Settles with `work`. An aborted run is lost at once, but this still waits for the work: until
 * it settles it may write to the thread and spend tokens, so the run must stay `running`. Work
 * that never settles is ended by `StaleRuns`.
 */
async function untilSettled<T>(
  work: () => Promise<T>,
  { signal, giveUp, onAborted }: RunSignals,
): Promise<T> {
  if (isAborted(signal)) {
    const error = abortErrorOf(signal);
    onAborted?.(endingOf(error));
    throw error;
  }
  const onAbort = (): void => {
    onAborted?.(endingOf(abortErrorOf(signal)));
  };
  let stopWaiting: () => void = () => undefined;
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await new Promise<T>((resolve, reject) => {
      stopWaiting = () => {
        reject(abortErrorOf(signal));
      };
      giveUp?.addEventListener('abort', stopWaiting, { once: true });
      if (giveUp?.aborted === true) stopWaiting();
      work().then(resolve, reject);
    }).finally(() => {
      // The abort wins over whatever the work returned or threw afterwards.
      if (isAborted(signal)) throw abortErrorOf(signal);
    });
  } finally {
    // `giveUp` lives as long as the process: a listener left there would keep every result.
    signal.removeEventListener('abort', onAbort);
    giveUp?.removeEventListener('abort', stopWaiting);
  }
}

/**
 * Runs the work of an admitted run and ends it, whatever happens (NFR-010): errors become a
 * status and a reason. Returns the ending that was stored, or null when the run had already been
 * ended by someone else.
 */
export function executeRun(
  deps: Pick<RunContextDeps, 'store' | 'logger'>,
  run: AdmittedRun,
  signals: RunSignals,
  work: () => Promise<WorkResult>,
): Promise<RunEnding | null> {
  const { store } = deps;
  const logger = deps.logger.child({ runId: run.id, kind: run.kind });

  const fail = async (error: unknown): Promise<RunEnding | null> => {
    const ending = endingOf(error);
    logger.warn({ reason: ending.failureReason, error: describeError(error) }, 'agent run failed');
    return (await store.finish(run.id, ending)) ? ending : null;
  };

  return withRunSpan(run, async (span) => {
    let result: RunEnding | null;
    try {
      await store.attachTrace(run.id, currentTraceId());
      const { ending, alongside } = await untilSettled(work, signals);
      result = (await store.finish(run.id, ending, alongside)) ? ending : null;
    } catch (error) {
      result = await fail(error);
    }
    span.setAttribute('lever.run.status', result?.status ?? 'superseded');
    if (result === null) logger.warn('agent run had already ended; its result was dropped');
    return result;
  });
}
