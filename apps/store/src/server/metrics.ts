import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

import type { EvaluationObserver, EventDeliveryMetrics, LeverAdapter } from '@/lever/adapter';
import type { ShowcaseMetrics } from '@/reco/showcase';

// SDK metrics exposed by the store (spec 001 section 10, store plan D8). "Evaluations per
// second" is `rate(lever_sdk_evaluations_total[1m])` in Prometheus. The event delivery metrics
// and the order outcomes are those of store-002 (D7).

export type ConfigSource = Pick<LeverAdapter, 'configAgeSeconds' | 'configVersion'>;
export type EventSource = Pick<LeverAdapter, 'eventMetrics'>;

const NO_EVENTS: EventSource = { eventMetrics: () => null };

export const EVENT_OUTCOMES = ['enqueued', 'sent', 'retried', 'dropped', 'rejected'] as const;
export type EventOutcome = (typeof EVENT_OUTCOMES)[number];

export type OrderOutcome = 'persisted' | 'failed';

const NO_CONFIG: ConfigSource = { configAgeSeconds: () => null, configVersion: () => null };

/** The showcase counters (store-003 D9) are part of the store metrics. */
export interface StoreMetrics extends ShowcaseMetrics {
  registry: Registry;
  observer: EvaluationObserver;
  /** Where the configuration age and version come from: the adapter in use. */
  setConfigSource(source: ConfigSource): void;
  /** Where the SDK event counters come from: the adapter in use. */
  setEventSource(source: EventSource): void;
  /** Counts a completed order (`persisted`) or one whose INSERT failed (`failed`). */
  orderOutcome(outcome: OrderOutcome): void;
}

export function createStoreMetrics(
  registry: Registry = new Registry(),
  options: { defaultMetrics?: boolean } = {},
): StoreMetrics {
  if (options.defaultMetrics ?? true) collectDefaultMetrics({ register: registry });

  const evaluations = new Counter({
    name: 'lever_sdk_evaluations_total',
    help: 'Flag and variant evaluations made by the store',
    labelNames: ['kind', 'key'] as const,
    registers: [registry],
  });
  const errors = new Counter({
    name: 'lever_sdk_evaluation_errors_total',
    help: 'Evaluations that failed and fell back to the default value or variant',
    labelNames: ['kind'] as const,
    registers: [registry],
  });

  let config: ConfigSource = NO_CONFIG;
  new Gauge({
    name: 'lever_sdk_config_age_seconds',
    help: 'Seconds since the SDK received its last valid configuration (no sample when unknown)',
    // Labelled so reset() removes the sample: an unlabelled gauge would report 0 instead.
    labelNames: ['source'] as const,
    registers: [registry],
    collect() {
      const age = config.configAgeSeconds();
      this.reset();
      if (age !== null) this.set({ source: 'lever' }, age);
    },
  });
  new Gauge({
    name: 'lever_sdk_config_version',
    help: 'Version of the configuration the SDK is using (no sample when unknown)',
    labelNames: ['source'] as const,
    registers: [registry],
    collect() {
      const version = config.configVersion();
      this.reset();
      if (version !== null) this.set({ source: 'lever' }, version);
    },
  });

  let events: EventSource = NO_EVENTS;
  // The SDK counters are cumulative; the Prometheus counter follows them by their growth since
  // the last collection, so it only ever grows and a restart of the client does not subtract.
  const lastSeen = new Map<EventOutcome, number>();
  const sdkEvents = new Counter({
    name: 'lever_store_sdk_events_total',
    help: 'Events handled by the SDK event queue, by outcome (enqueued, sent, retried, dropped, rejected)',
    labelNames: ['outcome'] as const,
    registers: [registry],
    collect() {
      const snapshot = events.eventMetrics();
      if (snapshot === null) return;
      for (const outcome of EVENT_OUTCOMES) {
        const current = snapshot[outcome];
        const previous = lastSeen.get(outcome) ?? 0;
        // A value below the last one means a new client: count it from zero.
        this.inc({ outcome }, current >= previous ? current - previous : current);
        lastSeen.set(outcome, current);
      }
    },
  });
  for (const outcome of EVENT_OUTCOMES) sdkEvents.inc({ outcome }, 0);
  new Gauge({
    name: 'lever_store_sdk_event_queue_size',
    help: 'Events waiting in the SDK queue (0 when events are not being sent)',
    registers: [registry],
    collect() {
      const snapshot: EventDeliveryMetrics | null = events.eventMetrics();
      this.set(snapshot?.queueSize ?? 0);
    },
  });

  const orders = new Counter({
    name: 'lever_store_orders_total',
    help: 'Checkout results: the order was written to store_orders (persisted) or the write failed',
    labelNames: ['outcome'] as const,
    registers: [registry],
  });
  for (const outcome of ['persisted', 'failed'] as const) orders.inc({ outcome }, 0);

  // Recommendations showcase (spec 003 section 11, store-003 D9).
  const recoRequests = new Counter({
    name: 'store_recommendation_requests_total',
    help: 'Calls to the recommendation service, by slot and outcome (ok, timeout, error, invalid_response, not_found)',
    labelNames: ['slot', 'outcome'] as const,
    registers: [registry],
  });
  const recoDuration = new Histogram({
    name: 'store_recommendation_duration_seconds',
    help: 'Duration of the calls to the recommendation service, by slot',
    labelNames: ['slot'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1],
    registers: [registry],
  });
  const showcaseOmitted = new Counter({
    name: 'store_showcase_omitted_total',
    help: 'Showcases left out of a page, by slot and reason',
    labelNames: ['slot', 'reason'] as const,
    registers: [registry],
  });

  return {
    registry,
    observer: {
      evaluated: (kind, key) => {
        evaluations.inc({ kind, key });
      },
      failed: (kind) => {
        errors.inc({ kind });
      },
    },
    setConfigSource(source) {
      config = source;
    },
    setEventSource(source) {
      events = source;
    },
    orderOutcome(outcome) {
      orders.inc({ outcome });
    },
    recommendationRequest(slot, outcome, seconds) {
      recoRequests.inc({ slot, outcome });
      recoDuration.observe({ slot }, seconds);
    },
    showcaseOmitted(slot, reason) {
      showcaseOmitted.inc({ slot, reason });
    },
  };
}

const GLOBAL_KEY = '__leverStoreMetrics';
type GlobalWithMetrics = typeof globalThis & { [GLOBAL_KEY]?: StoreMetrics };

/** One registry per process, kept across hot reloads of `next dev`. */
export function storeMetrics(): StoreMetrics {
  const scope = globalThis as GlobalWithMetrics;
  const existing = scope[GLOBAL_KEY];
  if (existing !== undefined) return existing;
  const created = createStoreMetrics();
  scope[GLOBAL_KEY] = created;
  return created;
}
