import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';

import { withSafety } from '@/lever/decorate';
import { createStubAdapter } from '@/lever/stub-adapter';
import { EMPTY_OVERRIDES } from '@/lever/stub-overrides';
import type { EventDeliveryMetrics } from '@/lever/adapter';
import { createStoreMetrics, storeMetrics } from '@/server/metrics';

import { GET } from '@/app/metrics/route';

import { USER, captureLogger } from './helpers';

function fresh() {
  return createStoreMetrics(new Registry(), { defaultMetrics: false });
}

describe('003 section 11: showcase metrics of the store (store-003 D9)', () => {
  it('003/AC-6.6: counts recommendation calls, their duration and omitted showcases', async () => {
    const metrics = fresh();
    metrics.recommendationRequest('home', 'ok', 0.012);
    metrics.recommendationRequest('home', 'timeout', 0.15);
    metrics.showcaseOmitted('product_page', 'error');
    const text = await metrics.registry.metrics();
    expect(text).toContain('store_recommendation_requests_total{slot="home",outcome="ok"} 1');
    expect(text).toContain('store_recommendation_requests_total{slot="home",outcome="timeout"} 1');
    expect(text).toContain('store_recommendation_duration_seconds_count{slot="home"} 2');
    expect(text).toContain('store_showcase_omitted_total{slot="product_page",reason="error"} 1');
  });
});

describe('section 10: SDK metrics exposed by the store', () => {
  it('section 10: counts evaluations by kind and key', async () => {
    const metrics = fresh();
    const lever = withSafety(
      createStubAdapter({ overrides: EMPTY_OVERRIDES, onExposure: () => undefined }),
      { logger: captureLogger().logger, observer: metrics.observer },
    );
    await lever.getFlag('new-banner', USER, false);
    await lever.getFlag('new-banner', USER, false);
    await lever.getVariant('checkout-layout', USER, 'one-page');

    const text = await metrics.registry.metrics();
    expect(text).toContain('lever_sdk_evaluations_total{kind="flag",key="new-banner"} 2');
    expect(text).toContain('lever_sdk_evaluations_total{kind="variant",key="checkout-layout"} 1');
  });

  it('section 10: counts evaluations that fell back after an error', async () => {
    const metrics = fresh();
    metrics.observer.failed('variant');
    expect(await metrics.registry.metrics()).toContain(
      'lever_sdk_evaluation_errors_total{kind="variant"} 1',
    );
  });

  it('section 10: exposes the configuration age and version, or no sample when unknown (stub)', async () => {
    const metrics = fresh();
    expect(await metrics.registry.metrics()).not.toMatch(/^lever_sdk_config_age_seconds\{/m);
    metrics.setConfigSource({ configAgeSeconds: () => 3.5, configVersion: () => 7 });
    expect(await metrics.registry.metrics()).toContain(
      'lever_sdk_config_age_seconds{source="lever"} 3.5',
    );
    expect(await metrics.registry.metrics()).toContain(
      'lever_sdk_config_version{source="lever"} 7',
    );
    metrics.setConfigSource({ configAgeSeconds: () => null, configVersion: () => null });
    expect(await metrics.registry.metrics()).not.toMatch(/^lever_sdk_config_age_seconds\{/m);
  });

  it('keeps one registry per process with the default Node metrics', async () => {
    expect(storeMetrics()).toBe(storeMetrics());
    expect(await storeMetrics().registry.metrics()).toContain('process_cpu_user_seconds_total');
  });
});

describe('store-002 D7: event delivery and order metrics', () => {
  const EVENTS: EventDeliveryMetrics = {
    enqueued: 10,
    sent: 7,
    retried: 2,
    dropped: 1,
    rejected: 0,
    queueSize: 3,
  };

  it('store-002 section 11: /metrics exposes enqueued, sent, retried and dropped events and the queue size', async () => {
    let snapshot: EventDeliveryMetrics | null = EVENTS;
    storeMetrics().setEventSource({ eventMetrics: () => snapshot });

    const response = await GET();
    const text = await response.text();
    expect(text).toContain('lever_store_sdk_events_total{outcome="enqueued"} 10');
    expect(text).toContain('lever_store_sdk_events_total{outcome="sent"} 7');
    expect(text).toContain('lever_store_sdk_events_total{outcome="retried"} 2');
    expect(text).toContain('lever_store_sdk_events_total{outcome="dropped"} 1');
    expect(text).toContain('lever_store_sdk_events_total{outcome="rejected"} 0');
    expect(text).toContain('lever_store_sdk_event_queue_size 3');

    snapshot = null;
    storeMetrics().setEventSource({ eventMetrics: () => null });
  });

  it('store-002 section 11: the counters follow the SDK without double counting and the queue size is a gauge', async () => {
    const metrics = fresh();
    let snapshot: EventDeliveryMetrics | null = EVENTS;
    metrics.setEventSource({ eventMetrics: () => snapshot });

    await metrics.registry.metrics();
    const text = await metrics.registry.metrics();
    expect(text).toContain('lever_store_sdk_events_total{outcome="sent"} 7');

    snapshot = { ...EVENTS, sent: 12, enqueued: 15, queueSize: 0 };
    const grown = await metrics.registry.metrics();
    expect(grown).toContain('lever_store_sdk_events_total{outcome="sent"} 12');
    expect(grown).toContain('lever_store_sdk_events_total{outcome="enqueued"} 15');
    expect(grown).toContain('lever_store_sdk_event_queue_size 0');
  });

  it('store-002 section 11: without events (stub, or no collector) the counters stay at zero and the queue is empty', async () => {
    const metrics = fresh();
    metrics.setEventSource({ eventMetrics: () => null });
    const text = await metrics.registry.metrics();
    for (const outcome of ['enqueued', 'sent', 'retried', 'dropped', 'rejected']) {
      expect(text).toContain(`lever_store_sdk_events_total{outcome="${outcome}"} 0`);
    }
    expect(text).toContain('lever_store_sdk_event_queue_size 0');
  });

  it('order outcome counter increments on persisted and failed', async () => {
    const metrics = fresh();
    expect(await metrics.registry.metrics()).toContain(
      'lever_store_orders_total{outcome="failed"} 0',
    );
    metrics.orderOutcome('persisted');
    metrics.orderOutcome('persisted');
    metrics.orderOutcome('failed');
    const text = await metrics.registry.metrics();
    expect(text).toContain('lever_store_orders_total{outcome="persisted"} 2');
    expect(text).toContain('lever_store_orders_total{outcome="failed"} 1');
  });
});
