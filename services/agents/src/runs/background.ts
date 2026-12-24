import { RunAbortedError } from './execute.js';

/**
 * Runs in progress in this process, in the background or behind a stream. Each has a deadline,
 * and shutdown waits for them before giving up (plan D10).
 */
export class ActiveRuns {
  private readonly runs = new Map<AbortController, Promise<unknown>>();
  private closing = false;

  /**
   * Starts `work`, which must settle once its signal aborts. `parent` is another reason to stop,
   * such as a client that disconnects.
   */
  start<T>(
    deadlineMs: number,
    work: (signal: AbortSignal) => Promise<T>,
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
    const running = work(signal).finally(() => {
      clearTimeout(timer);
      this.runs.delete(controller);
    });
    this.runs.set(controller, running);
    return running;
  }

  /** Waits up to `graceMs` for the runs, then interrupts the rest and waits for them to end. */
  async close(graceMs: number): Promise<void> {
    this.closing = true;
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs);
    });
    await Promise.race([this.settled(), grace]);
    clearTimeout(timer);
    for (const controller of this.runs.keys()) {
      controller.abort(new RunAbortedError('interrupted'));
    }
    await this.settled();
  }

  private async settled(): Promise<void> {
    await Promise.allSettled(this.runs.values());
  }
}
