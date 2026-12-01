import { collectorExposureEventSchema, trackEventSchema } from '@lever/schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { StreamConnection } from '../src/connection.js';

import { ExposureDedup } from '../src/exposure-dedup.js';
import { SDK_VERSION } from '../src/version.js';
import { createTestClient } from './client-helpers.js';
import { FakeCollector, type ScriptedResponse } from './fake-collector.js';
import { FakeDecision } from './fake-decision.js';
import { brUser, testConfig } from './fixtures.js';
import { eventually } from './helpers.js';

let decision: FakeDecision;
let collector: FakeCollector;
beforeAll(async () => {
  decision = await FakeDecision.start({ config: testConfig(1) });
});
afterAll(async () => {
  await decision.stop();
});
afterEach(async () => {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- unset until a test starts one
  await collector?.stop();
});

async function setup(script: ScriptedResponse[] = []) {
  collector = await FakeCollector.start(script);
  const test = createTestClient(decision.url, {
    events: { url: collector.url, flushIntervalMs: 20 },
  });
  expect(await test.client.ready()).toBe('ready');
  return test;
}

function sentEvents(): unknown[] {
  return collector.requests.flatMap(
    (request) => (request.body as { events?: unknown[] }).events ?? [],
  );
}

describe('ExposureDedup (Q11)', () => {
  it('002/AC-1.2: remembers keys and evicts the least recently used', () => {
    const dedup = new ExposureDedup(2);
    expect(dedup.seen('a')).toBe(false);
    expect(dedup.seen('b')).toBe(false);
    expect(dedup.seen('a')).toBe(true); // refreshes a; b is now the oldest
    expect(dedup.seen('c')).toBe(false); // evicts b
    expect(dedup.seen('a')).toBe(true);
    expect(dedup.seen('b')).toBe(false);
  });
});

describe('track (002/US-1)', () => {
  it('002/AC-1.1: track enqueues and returns immediately without throwing, even with the collector down', async () => {
    collector = await FakeCollector.start();
    const url = collector.url;
    await collector.stop();
    const { client } = createTestClient(decision.url, { events: { url, flushIntervalMs: 20 } });
    const track: (...args: Parameters<typeof client.track>) => unknown = client.track.bind(client);
    expect(track('purchase', brUser, { total: 10 })).toBeUndefined();
    expect(client.getMetrics().events?.enqueued).toBe(1);
  });

  it('002/AC-1.1: track builds a valid track event', async () => {
    const { client } = await setup();
    client.track('purchase', brUser, { total: 12.5, coupon: 'x', gift: true });
    await client.flush();
    const [event] = sentEvents();
    const parsed = trackEventSchema.parse(event);
    expect(parsed.name).toBe('purchase');
    expect(parsed.userId).toBe(brUser.id);
    expect(parsed.properties).toEqual({ total: 12.5, coupon: 'x', gift: true });
    expect(parsed.sdk).toEqual({ name: '@lever/sdk', version: SDK_VERSION });
    expect(collector.requests[0]?.path).toBe('/v1/events');
    expect(collector.requests[0]?.headers.authorization).toMatch(/^Bearer lvr_dev_/);
  });

  it('002/AC-1.1: properties default to an empty object', async () => {
    const { client } = await setup();
    client.track('page_view', brUser);
    await client.flush();
    expect(trackEventSchema.parse(sentEvents()[0]).properties).toEqual({});
  });

  it('002/AC-1.7: invalid events are dropped with a log and never throw', async () => {
    const { client, logger } = await setup();
    const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`p${i}`, i]));
    const nested = { deep: { secret: 'secret-value' } } as never;
    const noId = { attributes: { email: 'person@example.test' } } as never;

    expect(() => {
      client.track('Purchase', brUser, { total: 1 });
      client.track('Purchase', brUser, { total: 2 });
      client.track('nested', brUser, nested);
      client.track('many', brUser, tooMany);
      client.track('no_id', noId);
    }).not.toThrow();

    const metrics = client.getMetrics().events;
    expect(metrics?.dropped).toBe(5);
    expect(metrics?.enqueued).toBe(0);
    // Once per event name: Purchase is reported once.
    expect(logger.at('warn', 'invalid track event dropped')).toHaveLength(4);
    const logs = JSON.stringify(logger.entries);
    expect(logs).not.toContain('secret-value');
    expect(logs).not.toContain('person@example.test');
    expect(logs).not.toContain(brUser.id);
    await client.flush();
    expect(collector.requests).toHaveLength(0);
  });

  it('without the events option the client behaves as in spec 001', async () => {
    const { client } = createTestClient(decision.url);
    await client.ready();
    const track: (...args: Parameters<typeof client.track>) => unknown = client.track.bind(client);
    expect(track('purchase', brUser)).toBeUndefined();
    await expect(client.flush()).resolves.toBeUndefined();
    expect(client.getMetrics().events).toBeNull();
  });
});

describe('exposures to the collector (002/US-1)', () => {
  it('002/AC-1.2: exposures go to the collector besides the onExposure listeners', async () => {
    const { client } = await setup();
    const seen: unknown[] = [];
    client.onExposure((event) => seen.push(event));
    client.getVariant('checkout-layout', brUser);
    await client.flush();
    expect(seen).toHaveLength(1);
    const exposures = sentEvents().map((event) => collectorExposureEventSchema.parse(event));
    expect(exposures).toHaveLength(1);
    expect(exposures[0]).toMatchObject({
      experimentKey: 'checkout-layout',
      userId: brUser.id,
      sdk: { name: '@lever/sdk', version: SDK_VERSION },
    });
  });

  it('002/AC-1.2: the same user, experiment and variant is sent once (Q11) but every listener call still happens', async () => {
    const { client } = await setup();
    let calls = 0;
    client.onExposure(() => {
      calls += 1;
    });
    for (let i = 0; i < 5; i += 1) client.getVariant('checkout-layout', brUser);
    client.getVariant('checkout-layout', { id: 'another-user', attributes: {} });
    await client.flush();
    expect(calls).toBe(6);
    expect(sentEvents()).toHaveLength(2);
    expect(client.getMetrics().events?.enqueued).toBe(2);
  });

  it('a throwing onExposure listener does not stop the exposure from being queued', async () => {
    const { client } = await setup();
    client.onExposure(() => {
      throw new Error('listener bug');
    });
    expect(client.getVariant('checkout-layout', brUser)).toBe('one-page');
    await client.flush();
    expect(sentEvents()).toHaveLength(1);
  });

  it('does not queue exposures of experiments the user is not exposed to', async () => {
    const { client } = await setup();
    client.getVariant('paused-test', brUser);
    await client.flush();
    expect(sentEvents()).toHaveLength(0);
  });
});

describe('close and metrics', () => {
  it('002/AC-1.3: close() sends what is queued', async () => {
    collector = await FakeCollector.start();
    const { client } = createTestClient(decision.url, {
      events: { url: collector.url, flushIntervalMs: 600_000 },
    });
    client.track('purchase', brUser);
    client.track('purchase', brUser);
    await client.close();
    expect(sentEvents()).toHaveLength(2);
    await expect(client.close()).resolves.toBeUndefined();
  });

  it('close() never rejects and is bounded with the collector down', async () => {
    collector = await FakeCollector.start();
    const url = collector.url;
    await collector.stop();
    const { client } = createTestClient(decision.url, {
      events: { url, flushIntervalMs: 600_000, closeTimeoutMs: 100 },
    });
    client.track('purchase', brUser);
    await expect(client.close()).resolves.toBeUndefined();
  });

  it('getMetrics().events reports enqueued, sent, retried, dropped, rejected and queueSize', async () => {
    const { client } = await setup([
      {
        status: 202,
        body: { accepted: 1, rejected: [{ index: 1, code: 'invalid_event', message: 'bad' }] },
      },
    ]);
    client.track('purchase', brUser);
    client.track('purchase', brUser);
    client.track('Bad', brUser);
    expect(client.getMetrics().events).toMatchObject({ enqueued: 2, dropped: 1 });
    await client.flush();
    await eventually(() => {
      expect(client.getMetrics().events).toEqual({
        enqueued: 2,
        sent: 1,
        retried: 0,
        dropped: 1,
        rejected: 1,
        queueSize: 0,
      });
    });
  });

  it('counts events lost to a refused batch (other 4xx) as dropped', async () => {
    const { client } = await setup([{ status: 400, body: { error: 'bad' } }]);
    client.track('purchase', brUser);
    client.track('purchase', brUser);
    await client.flush();
    expect(client.getMetrics().events).toMatchObject({ enqueued: 2, sent: 0, dropped: 2 });
  });

  it('counts retried events when the collector fails', async () => {
    const { client } = await setup([{ status: 503 }]);
    client.track('purchase', brUser);
    await client.flush();
    await eventually(() => {
      expect(client.getMetrics().events).toMatchObject({ sent: 1, retried: 1 });
    });
  });

  it('counts queue overflow as dropped', async () => {
    collector = await FakeCollector.start();
    const { client } = createTestClient(decision.url, {
      events: { url: collector.url, flushIntervalMs: 600_000, maxQueueSize: 2, maxBatchSize: 500 },
    });
    for (let i = 0; i < 5; i += 1) client.track('purchase', brUser);
    expect(client.getMetrics().events).toMatchObject({ enqueued: 5, dropped: 3, queueSize: 2 });
  });
});

describe('hostile input never throws (focus 3)', () => {
  const SECRET = 'SECRET-MARKER-9f3a';

  function throwingGetter(): never {
    return Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        throw new Error(SECRET);
      },
    }) as never;
  }

  it('002/AC-1.7: track with a throwing getter, a circular object and a null user does not throw', async () => {
    const { client, logger } = await setup();
    const circular: Record<string, unknown> = { note: SECRET };
    circular.self = circular;
    const nullUser = null as never;

    expect(() => {
      client.track('getter_case', brUser, throwingGetter());
      client.track('circular_case', brUser, circular as never);
      client.track('null_user', nullUser, { note: SECRET });
    }).not.toThrow();

    expect(client.getMetrics().events).toMatchObject({ enqueued: 0, dropped: 3 });
    expect(logger.at('warn', 'track failed unexpectedly; event dropped')).toHaveLength(1);
    expect(JSON.stringify(logger.entries)).not.toContain(SECRET);
    expect(JSON.stringify(logger.entries)).not.toContain(brUser.id);
  });

  it('getVariant with a user whose attributes getter throws does not throw', async () => {
    const { client, logger } = await setup();
    const user = { id: 'hostile-user', attributes: throwingGetter() };
    let variant: string | null | undefined;
    expect(() => {
      variant = client.getVariant('checkout-layout', user);
    }).not.toThrow();
    expect(variant).toBeNull();
    expect(JSON.stringify(logger.entries)).not.toContain(SECRET);
    expect(JSON.stringify(logger.entries)).not.toContain('hostile-user');
  });
});

describe('final review hardening (events)', () => {
  it('002/AC-1.7: track survives an error whose name and constructor access throw', async () => {
    const { client } = await setup();
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile get');
        },
        getPrototypeOf() {
          throw new Error('hostile prototype');
        },
      },
    );
    const properties = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the point of the test
        throw hostile;
      },
    }) as never;
    expect(() => {
      client.track('hostile_case', brUser, properties);
    }).not.toThrow();
    expect(client.getMetrics().events).toMatchObject({ enqueued: 0, dropped: 1 });
  });

  it('close() still awaits the sender last send when the stream close rejects', async () => {
    collector = await FakeCollector.start();
    const { client } = createTestClient(decision.url, {
      events: { url: collector.url, flushIntervalMs: 600_000 },
    });
    const spy = vi
      .spyOn(StreamConnection.prototype, 'close')
      .mockRejectedValue(new Error('close failed'));
    try {
      client.track('purchase', brUser);
      await client.close();
      expect(sentEvents()).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('dynamic invalid event names do not exhaust the evaluation warning cap', async () => {
    const { client, logger } = await setup();
    for (let i = 0; i < 1_100; i += 1) client.track(`Bad_${i}`, brUser);
    client.getFlag('no-such-flag', brUser, false);
    expect(logger.at('warn', 'unknown flag; serving the default value')).toHaveLength(1);
  });

  it('track and exposures after close() are dropped, with at most one warning', async () => {
    collector = await FakeCollector.start();
    const { client, logger } = createTestClient(decision.url, {
      events: { url: collector.url, flushIntervalMs: 600_000 },
    });
    expect(await client.ready()).toBe('ready');
    await client.close();
    for (let i = 0; i < 5; i += 1) client.track('purchase', brUser);
    client.getVariant('checkout-layout', brUser);
    expect(client.getMetrics().events).toMatchObject({ enqueued: 0, dropped: 6, queueSize: 0 });
    expect(logger.at('warn', 'event dropped: the client is closed')).toHaveLength(1);
  });
});
