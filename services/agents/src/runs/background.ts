import { RunAbortedError } from './execute.js';

/** How long an interrupted run has to stop before the shutdown ends it anyway. */
const DEFAULT_SETTLE_MS = 2_000;

/**
 * Runs in progress in this process, in the background or behind a stream. Each has a deadline,
 * and shutdown waits for them before giving up (plan D10).
 */
export class ActiveRuns {
  private readonly runs = new Map<AbortController, Promise<unknown>>();
  private readonly settleMs: number;
  private readonly givenUp = new AbortController();
  private closing = false;

  constructor(settleMs = DEFAULT_SETTLE_MS) {
    this.settleMs = settleMs;
  }

  /**
   * Starts `work`, which must stop once `signal` aborts and must not wait for its graph once
   * `giveUp` does. `parent` is another reason to stop, such as a client that disconnects.
   */
  start<T>(
    deadlineMs: number,
    work: (signals: { signal: AbortSignal; giveUp: AbortSignal }) => Promise<T>,
    parent?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new RunAbortedError('timeout'));
    }, deadlineMs);
    // Admitted while the service was stopping.
    if (this.closing) controller.abort(new RunAbortedError('interrupted'));

    const signal =
      parent === undefined ? controller.signal : AbortSignal.any([controller.signal, parent]);
    const running = work({ signal, giveUp: this.givenUp.signal }).finally(() => {
      clearTimeout(timer);
      this.runs.delete(controller);
    });
    this.runs.set(controller, running);
    return running;
  }

  /** Waits up to `graceMs` for the runs, then interrupts the rest and waits for them to end. */
  async close(graceMs: number): Promise<void> {
    this.closing = true;
    await this.settledWithin(graceMs);
    for (const controller of this.runs.keys()) {
      controller.abort(new RunAbortedError('interrupted'));
    }
    await this.settledWithin(this.settleMs);
    this.givenUp.abort();
    await this.settled();
  }

  private async settledWithin(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    await Promise.race([this.settled(), limit]);
    clearTimeout(timer);
  }

  /** Also waits for the runs started meanwhile. */
  private async settled(): Promise<void> {
    while (this.runs.size > 0) await Promise.allSettled(this.runs.values());
  }
}
