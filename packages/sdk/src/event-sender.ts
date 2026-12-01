import { eventBatchResponseSchema, type CollectorEvent } from '@lever/schemas';

import type { Backoff } from './backoff.js';
import type { EventQueue } from './event-queue.js';
import type { LeverLogger } from './logger.js';

/** A hung collector must not block `flush()` forever. */
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
/** A hostile `Retry-After` must not park the sender for hours. */
const MAX_RETRY_AFTER_MS = 600_000;

export interface EventSenderOptions {
  /** Full URL of the collector endpoint (`POST`). */
  url: string;
  apiKey: string;
  queue: EventQueue;
  maxBatchSize: number;
  flushIntervalMs: number;
  /** The sender's own backoff, independent of the stream's. */
  backoff: Backoff;
  logger: LeverLogger;
  fetch?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
}

/** All counters are in events, not batches. */
export interface EventSenderCounters {
  sent: number;
  retried: number;
  rejected: number;
  /** Events lost with a batch the collector refused (other 4xx, or 401/403). */
  dropped: number;
}

type Outcome =
  | { kind: 'accepted'; accepted: number; rejected: Record<string, number>; rejectedCount: number }
  | { kind: 'retry'; reason: string; status?: number; retryAfterMs: number }
  | { kind: 'drop'; status: number }
  | { kind: 'halt'; status: number };

interface Waiter {
  /** Events still to be settled (sent, dropped or rejected) before the flush resolves. */
  remaining: number;
  resolve: () => void;
}

/** `Retry-After` in milliseconds: delay-seconds or an HTTP date. An invalid value is ignored. */
function parseRetryAfter(value: string | null, now: number): number {
  if (value === null) return 0;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.min(MAX_RETRY_AFTER_MS, Number(text) * 1_000);
  const date = Date.parse(text);
  if (Number.isNaN(date)) return 0;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, date - now));
}

/**
 * Sends the queued events to the collector in batches (sdk-events plan, D3, D4, D6).
 *
 * - One send at a time: a single drain loop takes a batch out of the queue, posts it and decides.
 *   The interval timer, the early send (queue reached `maxBatchSize`), `flush()` and `close()` only
 *   start that loop or wait for it; none of them sends on its own.
 * - A batch that fails with a network error, 5xx or 429 goes back to the front of the queue
 *   untouched (same `eventId`s, same order, so the silver deduplicates) and the loop waits
 *   `max(backoff, Retry-After)` before trying again.
 * - 202: the batch is done; `rejected` events are invalid and are not retried. Any other 4xx drops
 *   the batch; 401 and 403 also stop all sending (the key is wrong, retrying only drops batches).
 * - Memory is bounded by `maxQueueSize` plus the one batch in flight.
 *
 * Logs carry counts, statuses and rejection codes only, never the user id or property values.
 * Nothing here throws or rejects.
 */
export class EventSender {
  readonly counters: EventSenderCounters = { sent: 0, retried: 0, rejected: 0, dropped: 0 };

  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private kickScheduled = false;
  private halted = false;
  /** Set when close() gives up (or finishes): nothing is sent after it. */
  private abandoned = false;
  private closing: Promise<{ unsent: number }> | undefined;
  private inFlight: CollectorEvent[] = [];
  private abortRequest: (() => void) | undefined;
  private wakeSleep: (() => void) | undefined;
  private waiters: Waiter[] = [];

  constructor(private readonly options: EventSenderOptions) {
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /** Starts the interval timer. It never keeps the process alive. */
  start(): void {
    if (this.timer || this.abandoned || this.closing) return;
    this.timer = setInterval(() => {
      this.kick();
    }, this.options.flushIntervalMs);
    this.timer.unref();
  }

  /** Queues the event and sends early when a full batch is waiting. Never throws. */
  enqueue(event: CollectorEvent): 'queued' | 'too_large' {
    let result: 'queued' | 'too_large';
    try {
      result = this.options.queue.push(event);
    } catch {
      return 'too_large';
    }
    if (result === 'queued' && this.options.queue.size >= this.options.maxBatchSize) {
      this.scheduleKick();
    }
    return result;
  }

  /**
   * Resolves once everything queued (and in flight) at the call has been sent, retried to
   * success or dropped. While the sender backs off it waits for the next attempt. It also
   * resolves when sending is stopped (bad key, closed). Never rejects.
   */
  flush(): Promise<void> {
    const pending = this.options.queue.size + this.inFlight.length;
    if (pending === 0 || this.halted || this.abandoned) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiters.push({ remaining: pending, resolve });
      this.kick();
    });
  }

  /**
   * Stops the timers and makes a last attempt to send what is left, for at most `timeoutMs`.
   * Resolves with the events it could not send (queue plus the batch in flight). Idempotent
   * and never rejects.
   */
  close(timeoutMs: number): Promise<{ unsent: number }> {
    this.closing ??= this.runClose(timeoutMs);
    return this.closing;
  }

  private async runClose(timeoutMs: number): Promise<{ unsent: number }> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      // Exception to "timers never keep the process alive": during close() the process must
      // survive the last bounded send, so this timer (and the retry sleep) stay ref'd.
      timeout = setTimeout(resolve, Math.max(0, timeoutMs));
    });
    // A pending backoff sleep must not swallow the last attempt: wake it and forget the backoff,
    // so the loop retries at once ("um último flush()" means an immediate attempt).
    this.options.backoff.reset();
    const flushing = this.flush();
    this.wakeSleep?.();
    await Promise.race([flushing, expired]);
    clearTimeout(timeout);

    // Counted before the abort: an aborted request puts its batch back in the queue.
    const unsent = this.options.queue.size + this.inFlight.length;
    this.abandoned = true;
    this.abortRequest?.();
    this.wakeSleep?.();
    this.releaseWaiters();
    if (unsent > 0) {
      this.options.logger.warn({ unsent }, 'lever sdk closed with events that were not sent');
    }
    return { unsent };
  }

  /**
   * The early send runs on a later macrotask, never inside `track()`: the call that fills a batch
   * stays O(push) and the batch is serialized off the caller's path (NFR-004, by design).
   */
  private scheduleKick(): void {
    if (this.kickScheduled) return;
    this.kickScheduled = true;
    setImmediate(() => {
      this.kickScheduled = false;
      this.kick();
    });
  }

  private kick(): void {
    if (this.running || this.halted || this.abandoned || this.options.queue.size === 0) return;
    this.running = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (!this.halted && !this.abandoned) {
        const batch = this.options.queue.takeBatch(this.options.maxBatchSize);
        if (batch.length === 0) break;
        this.inFlight = batch;
        const outcome = await this.attempt(batch);
        this.inFlight = [];
        await this.apply(batch, outcome);
      }
    } catch (error) {
      // attempt() and apply() do not throw; this keeps a bug from becoming an unhandled rejection.
      try {
        this.options.logger.error({ error }, 'lever sdk event sender failed unexpectedly');
      } catch {
        // A throwing app logger must not become an unhandled rejection.
      }
    } finally {
      // Same tick as the last queue check, so an enqueue cannot slip in between and be stranded.
      this.running = false;
      if (this.halted || this.abandoned || this.options.queue.size === 0) this.releaseWaiters();
    }
  }

  private async apply(batch: CollectorEvent[], outcome: Outcome): Promise<void> {
    const { counters, options } = this;
    switch (outcome.kind) {
      case 'accepted':
        counters.sent += outcome.accepted;
        counters.rejected += outcome.rejectedCount;
        options.backoff.reset();
        if (outcome.rejectedCount > 0) {
          options.logger.warn(
            { rejected: outcome.rejectedCount, codes: outcome.rejected },
            'collector rejected events',
          );
        }
        this.settle(batch.length);
        return;
      case 'drop':
        counters.dropped += batch.length;
        options.logger.error(
          { status: outcome.status, events: batch.length },
          'collector refused the batch; dropping it',
        );
        this.settle(batch.length);
        return;
      case 'halt':
        counters.dropped += batch.length;
        options.logger.error(
          { status: outcome.status, events: batch.length },
          'collector refused the API key; event sending is stopped',
        );
        this.halted = true;
        return;
      case 'retry': {
        options.queue.unshift(batch);
        // close() abandoned the request: the batch is reported as unsent, not as a retry.
        if (this.abandoned) return;
        counters.retried += batch.length;
        const delayMs = Math.max(options.backoff.next(), outcome.retryAfterMs);
        options.logger.warn(
          { reason: outcome.reason, status: outcome.status, events: batch.length, delayMs },
          'event batch failed; will retry',
        );
        await this.sleep(delayMs);
      }
    }
  }

  /** Counts events that are finished (sent, rejected or dropped) against the pending flushes. */
  private settle(events: number): void {
    for (const waiter of this.waiters) waiter.remaining -= events;
    this.resolveWhere((waiter) => waiter.remaining <= 0);
  }

  private releaseWaiters(): void {
    this.resolveWhere(() => true);
  }

  private resolveWhere(predicate: (waiter: Waiter) => boolean): void {
    const done = this.waiters.filter(predicate);
    this.waiters = this.waiters.filter((waiter) => !predicate(waiter));
    for (const waiter of done) waiter.resolve();
  }

  private sleep(ms: number): Promise<void> {
    if (this.abandoned) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        if (this.wakeSleep === done) this.wakeSleep = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      // Ref'd while close() runs (bounded by its timeout); unref'd otherwise.
      if (!this.closing) timer.unref();
      this.wakeSleep = done;
    });
  }

  /** One POST. Never throws: every failure becomes an outcome. */
  private async attempt(batch: CollectorEvent[]): Promise<Outcome> {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, this.requestTimeoutMs);
    timeout.unref();
    this.abortRequest = () => {
      controller.abort();
    };
    try {
      const response = await this.fetchFn(this.options.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ events: batch }),
        signal: controller.signal,
      });
      return await this.classify(response, batch.length);
    } catch (error) {
      const reason = controller.signal.aborted
        ? 'request timed out or was aborted'
        : error instanceof Error
          ? error.message
          : 'network error';
      return { kind: 'retry', reason, retryAfterMs: 0 };
    } finally {
      clearTimeout(timeout);
      this.abortRequest = undefined;
    }
  }

  private async classify(response: Response, events: number): Promise<Outcome> {
    const { status } = response;
    if (status >= 200 && status < 300) {
      return this.readAccepted(response, events);
    }
    // The body is never read or logged: it could echo event contents.
    void response.body?.cancel().catch(() => undefined);
    if (status === 401 || status === 403) return { kind: 'halt', status };
    if (status === 429 || status >= 500) {
      return {
        kind: 'retry',
        reason: 'collector unavailable',
        status,
        retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), this.now()),
      };
    }
    return { kind: 'drop', status };
  }

  private async readAccepted(response: Response, events: number): Promise<Outcome> {
    try {
      const parsed = eventBatchResponseSchema.safeParse(await response.json());
      if (parsed.success) {
        const codes: Record<string, number> = {};
        for (const item of parsed.data.rejected) codes[item.code] = (codes[item.code] ?? 0) + 1;
        const rejectedCount = parsed.data.rejected.length;
        return {
          kind: 'accepted',
          accepted: Math.max(0, events - rejectedCount),
          rejected: codes,
          rejectedCount,
        };
      }
    } catch {
      // Falls through: the collector accepted the batch, only its answer is unreadable.
    }
    this.options.logger.warn({ events }, 'collector answered 2xx with an unreadable body');
    return { kind: 'accepted', accepted: events, rejected: {}, rejectedCount: 0 };
  }
}
