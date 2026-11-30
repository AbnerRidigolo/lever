import type { ConnectionState } from './connection.js';

/**
 * Snapshot returned by `getMetrics()` (spec 001 section 10, sdk plan D11). Counters only grow, so
 * the app turns them into rates (evaluations per second) with Prometheus `rate()`. The SDK does not
 * depend on any metrics library: the app reads this snapshot when its own metrics are collected.
 */
export interface LeverClientMetrics {
  /** `getFlag` calls. */
  flagEvaluations: number;
  /** `getVariant` calls. */
  experimentEvaluations: number;
  /** Evaluations where the evaluator threw or returned a value of the wrong type (D7). */
  evaluationErrors: number;
  /** Stream messages rejected by the schema (D8). */
  invalidMessages: number;
  /** Reconnection attempts scheduled after a failure (D3). */
  reconnects: number;
  /** Version of the cached configuration; null before the first one. */
  configVersion: number | null;
  /** Time since the server last confirmed the configuration (`config` or `ping`); null without one. */
  configAgeMs: number | null;
  connection: ConnectionState;
  /** Event delivery counters; null when the client was created without the `events` option. */
  events: LeverEventMetrics | null;
}

/** Event delivery counters (sdk-events D7). Counters are in events and only grow. */
export interface LeverEventMetrics {
  /** Events accepted into the queue (`track` calls and first exposures of a user). */
  enqueued: number;
  /** Events the collector accepted. */
  sent: number;
  /** Events sent again after a failed attempt (an event can be counted more than once). */
  retried: number;
  /** Events discarded: invalid, too large for a batch, evicted from a full queue, or lost with a batch the collector refused (4xx). */
  dropped: number;
  /** Events the collector refused as invalid inside an accepted batch. */
  rejected: number;
  /** Events waiting in the queue (not counting a batch in flight). */
  queueSize: number;
}

/** The counters owned by the client. */
export class ClientCounters {
  flagEvaluations = 0;
  experimentEvaluations = 0;
  evaluationErrors = 0;
  invalidMessages = 0;
  eventsEnqueued = 0;
  /** Invalid and too-large events; queue overflow is counted by the queue itself. */
  eventsDropped = 0;
}
