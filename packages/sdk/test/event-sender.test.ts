import type { CollectorEvent, TrackEvent } from '@lever/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Backoff } from '../src/backoff.js';
import { EventQueue } from '../src/event-queue.js';
import { EventSender } from '../src/event-sender.js';

import { FakeCollector, type ScriptedResponse } from './fake-collector.js';
import { capturingLogger } from './helpers.js';

const API_KEY = 'lvr_dev_test-key-for-sender';
const SECRET_USER = 'secret-user-42';
const SECRET_VALUE = 'secret-property-value';

function makeEvent(index: number): TrackEvent {
  return {
    type: 'track',
    eventId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: 'purchase',
    userId: SECRET_USER,
    timestamp: '2026-01-01T00:00:00.000Z',
    properties: { note: SECRET_VALUE },
    sdk: { name: '@lever/sdk', version: '0.1.0' },
  };
}

function ids(events: CollectorEvent[]): string[] {
  return events.map((event) => event.eventId);
}

function bodyText(init: RequestInit | undefined): string {
  return typeof init?.body === 'string' ? init.body : '';
}

type FetchStub = ReturnType<typeof vi.fn<typeof fetch>>;

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function accepted(count: number): Response {
  return jsonResponse(202, { accepted: count, rejected: [] });
}

/** A fetch that answers from a script and then accepts everything; `Error` entries are network errors. */
function scriptedFetch(script: (Response | Error)[] = []): FetchStub {
  const pending = [...script];
  return vi.fn<typeof fetch>((_input, init) => {
    const next = pending.shift();
    if (next instanceof Error) return Promise.reject(next);
    if (next) return Promise.resolve(next);
    const body = JSON.parse(bodyText(init)) as { events: unknown[] };
    return Promise.resolve(accepted(body.events.length));
  });
}

function sentIds(stub: FetchStub): string[][] {
  return stub.mock.calls.map(([, init]) => {
    const body = JSON.parse(bodyText(init)) as { events: CollectorEvent[] };
    return ids(body.events);
  });
}

interface BuildOptions {
  url?: string;
  fetch?: typeof fetch;
  maxBatchSize?: number;
  maxQueueSize?: number;
  flushIntervalMs?: number;
  backoff?: { initialDelayMs: number; maxDelayMs: number };
}

function build(options: BuildOptions = {}) {
  const queue = new EventQueue({ maxSize: options.maxQueueSize ?? 1_000 });
  const logger = capturingLogger();
  const sender = new EventSender({
    url: options.url ?? 'http://collector.test/v1/events',
    apiKey: API_KEY,
    queue,
    maxBatchSize: options.maxBatchSize ?? 100,
    flushIntervalMs: options.flushIntervalMs ?? 5_000,
    backoff: new Backoff(options.backoff ?? { initialDelayMs: 500, maxDelayMs: 30_000 }, () => 1),
    logger,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return { queue, logger, sender };
}

describe('event sender, timing (fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('002/AC-1.3: sends when maxBatchSize is reached or flushIntervalMs elapses, whichever comes first', async () => {
    const stub = scriptedFetch();
    const { sender } = build({ fetch: stub, maxBatchSize: 3, flushIntervalMs: 1_000 });
    sender.start();

    sender.enqueue(makeEvent(1));
    sender.enqueue(makeEvent(2));
    await vi.advanceTimersByTimeAsync(10);
    expect(stub).not.toHaveBeenCalled();

    sender.enqueue(makeEvent(3));
    await vi.advanceTimersByTimeAsync(0);
    expect(sentIds(stub)).toEqual([ids([makeEvent(1), makeEvent(2), makeEvent(3)])]);

    sender.enqueue(makeEvent(4));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentIds(stub)).toHaveLength(2);
    expect(sentIds(stub)[1]).toEqual(ids([makeEvent(4)]));
    expect(sender.counters.sent).toBe(4);
    await sender.close(0);
  });

  it('002/AC-1.5: retries on network errors, 5xx and 429 with exponential backoff', async () => {
    const failures: (Response | Error)[] = [
      new TypeError('fetch failed'),
      jsonResponse(503, {}),
      jsonResponse(429, {}),
      jsonResponse(500, {}),
      jsonResponse(502, {}),
      jsonResponse(503, {}),
      jsonResponse(503, {}),
      jsonResponse(503, {}),
    ];
    const times: number[] = [];
    const stub = scriptedFetch(failures);
    const timed = vi.fn<typeof fetch>((input, init) => {
      times.push(Date.now());
      return stub(input, init);
    });
    const { sender } = build({ fetch: timed });
    sender.enqueue(makeEvent(1));
    const done = sender.flush();
    await vi.advanceTimersByTimeAsync(200_000);
    await done;

    const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
    expect(gaps).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(sender.counters.sent).toBe(1);
    expect(sender.counters.retried).toBe(8);
  });

  it('002/AC-1.5: Retry-After is the minimum delay', async () => {
    const times: number[] = [];
    const stub = scriptedFetch([
      jsonResponse(503, {}, { 'retry-after': '10' }),
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(503, {}, { 'retry-after': 'soon' }),
    ]);
    const timed = vi.fn<typeof fetch>((input, init) => {
      times.push(Date.now());
      return stub(input, init);
    });
    const { sender } = build({ fetch: timed });
    sender.enqueue(makeEvent(1));
    const done = sender.flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;

    const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
    // 10 s from the header (backoff 500 ms); 1 s from backoff (header 0); 2 s from backoff (invalid header ignored).
    expect(gaps).toEqual([10_000, 1_000, 2_000]);
  });

  it('401 and 403 stop sending and log once', async () => {
    for (const status of [401, 403]) {
      const stub = scriptedFetch([jsonResponse(status, {})]);
      const { sender, logger } = build({ fetch: stub, maxBatchSize: 1 });
      sender.enqueue(makeEvent(1));
      sender.enqueue(makeEvent(2));
      await sender.flush();
      expect(stub).toHaveBeenCalledTimes(1);

      sender.enqueue(makeEvent(3));
      sender.start();
      await vi.advanceTimersByTimeAsync(20_000);
      await sender.flush();
      expect(stub).toHaveBeenCalledTimes(1);
      expect(logger.at('error')).toHaveLength(1);
      expect(logger.at('error')[0]?.fields).toMatchObject({ status });
      // The refused batch (1 event) is lost and counted; the rest stays queued, unsent.
      expect(sender.counters.dropped).toBe(1);
      await sender.close(0);
    }
  });

  it('close() flushes within the timeout and reports what it could not send', async () => {
    const stub = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));
    const { sender, logger } = build({ fetch: stub });
    sender.start();
    for (const index of [1, 2, 3]) sender.enqueue(makeEvent(index));

    const started = Date.now();
    const closing = sender.close(100);
    expect(sender.close(100)).toBe(closing);
    await vi.advanceTimersByTimeAsync(100);
    await expect(closing).resolves.toEqual({ unsent: 3 });
    expect(Date.now() - started).toBeLessThanOrEqual(100);
    const lines = logger.entries.filter((entry) => entry.fields.unsent !== undefined);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.fields.unsent).toBe(3);

    // Nothing is sent after close, not even by the interval timer.
    const calls = stub.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stub.mock.calls.length).toBe(calls);
  });

  it('close() counts the batch in flight as unsent and aborts a hung request', async () => {
    let aborted = false;
    const stub = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const { sender } = build({ fetch: stub, maxBatchSize: 2 });
    for (const index of [1, 2, 3]) sender.enqueue(makeEvent(index));
    await vi.advanceTimersByTimeAsync(0);
    const closing = sender.close(50);
    await vi.advanceTimersByTimeAsync(50);
    await expect(closing).resolves.toEqual({ unsent: 3 });
    expect(aborted).toBe(true);
  });

  it('002/AC-1.3: close() during a backoff sleep makes an immediate last attempt', async () => {
    let healthy = false;
    const stub = vi.fn<typeof fetch>((_input, init) => {
      if (!healthy) return Promise.resolve(jsonResponse(503, {}));
      const body = JSON.parse(bodyText(init)) as { events: unknown[] };
      return Promise.resolve(accepted(body.events.length));
    });
    const { sender } = build({
      fetch: stub,
      backoff: { initialDelayMs: 8_000, maxDelayMs: 30_000 },
    });
    sender.enqueue(makeEvent(1));
    void sender.flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(stub).toHaveBeenCalledTimes(1);

    healthy = true;
    const closing = sender.close(100);
    await vi.advanceTimersByTimeAsync(0);
    await expect(closing).resolves.toEqual({ unsent: 0 });
    expect(stub).toHaveBeenCalledTimes(2);
    expect(sender.counters.sent).toBe(1);
  });

  it('a batch abandoned by close() is not counted as retried nor logged as "will retry"', async () => {
    const stub = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const { sender, logger } = build({ fetch: stub });
    sender.enqueue(makeEvent(1));
    void sender.flush();
    await vi.advanceTimersByTimeAsync(0);
    const closing = sender.close(50);
    await vi.advanceTimersByTimeAsync(50);
    await closing;
    await vi.advanceTimersByTimeAsync(0);
    expect(sender.counters.retried).toBe(0);
    expect(logger.at('warn', 'event batch failed; will retry')).toHaveLength(0);
  });

  it('a throwing app logger cannot cause an unhandled rejection in the drain loop', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const stub = scriptedFetch([new TypeError('fetch failed')]);
      const { sender, logger } = build({ fetch: stub });
      const boom = (): never => {
        throw new Error('logger bug');
      };
      logger.warn = boom;
      logger.error = boom;
      sender.enqueue(makeEvent(1));
      void sender.flush();
      await vi.advanceTimersByTimeAsync(100);
      await sender.close(0);
      await vi.advanceTimersByTimeAsync(0);
      // Let Node deliver any pending rejection notice.
      vi.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('002/NFR-004: enqueue never sends or serializes a batch inside the call', async () => {
    const stub = scriptedFetch();
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      const { sender } = build({ fetch: stub, maxBatchSize: 2 });
      sender.enqueue(makeEvent(1));
      stringify.mockClear();
      sender.enqueue(makeEvent(2)); // fills the batch
      expect(stub).not.toHaveBeenCalled();
      // push() sizes the single event; no batch body ({ events }) is built inside the call.
      expect(
        stringify.mock.calls.some(
          ([value]) => (value as { events?: unknown }).events !== undefined,
        ),
      ).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(stub).toHaveBeenCalledTimes(1);
      await sender.close(0);
    } finally {
      stringify.mockRestore();
    }
  });

  it('close() resolves with nothing unsent when the collector is healthy', async () => {
    const stub = scriptedFetch();
    const { sender, logger } = build({ fetch: stub });
    sender.enqueue(makeEvent(1));
    await expect(sender.close(1_000)).resolves.toEqual({ unsent: 0 });
    expect(stub).toHaveBeenCalledTimes(1);
    expect(logger.entries).toHaveLength(0);
  });

  it('never runs two sends at once, even with concurrent flush() calls', async () => {
    let active = 0;
    let maxActive = 0;
    const stub = vi.fn<typeof fetch>(async (_input, init) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      const body = JSON.parse(bodyText(init)) as { events: unknown[] };
      return accepted(body.events.length);
    });
    const { sender } = build({ fetch: stub, maxBatchSize: 2 });
    sender.start();
    for (const index of [1, 2, 3, 4, 5]) sender.enqueue(makeEvent(index));
    const flushes = Promise.all([sender.flush(), sender.flush(), sender.flush()]);
    await vi.advanceTimersByTimeAsync(5_000);
    await flushes;
    expect(maxActive).toBe(1);
    expect(sender.counters.sent).toBe(5);
    await sender.close(0);
  });

  it('keeps memory bounded by maxQueueSize + maxBatchSize during a long outage', async () => {
    const stub = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));
    const { sender, queue } = build({ fetch: stub, maxBatchSize: 2, maxQueueSize: 5 });
    sender.start();
    for (let index = 1; index <= 40; index += 1) {
      sender.enqueue(makeEvent(index));
      await vi.advanceTimersByTimeAsync(300);
      expect(queue.size).toBeLessThanOrEqual(5);
    }
    expect(queue.dropped).toBeGreaterThan(0);
    const closing = sender.close(0);
    await vi.advanceTimersByTimeAsync(0);
    await closing;
  });

  it('enqueue returns too_large for an oversized event and queued otherwise, without throwing', () => {
    const { sender, queue } = build({ fetch: scriptedFetch() });
    const huge = { ...makeEvent(1), properties: { note: 'x'.repeat(600_000) } };
    expect(sender.enqueue(huge)).toBe('too_large');
    expect(queue.size).toBe(0);
    expect(sender.enqueue(makeEvent(2))).toBe('queued');
    expect(queue.size).toBe(1);
  });
});

describe('event sender, real HTTP (fake collector)', () => {
  let collector: FakeCollector;
  const fast = { initialDelayMs: 5, maxDelayMs: 20 };

  async function startCollector(script: ScriptedResponse[] = []): Promise<void> {
    collector = await FakeCollector.start(script);
  }

  afterEach(async () => {
    await collector.stop();
  });

  it('002/AC-1.3: flush() sends what is queued and resolves after the response', async () => {
    await startCollector();
    const { sender } = build({ url: `${collector.url}/v1/events`, backoff: fast });
    for (const index of [1, 2, 3]) sender.enqueue(makeEvent(index));
    await sender.flush();

    expect(collector.batchIds()).toEqual([ids([1, 2, 3].map(makeEvent))]);
    const request = collector.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/v1/events');
    expect(request?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(request?.headers['content-type']).toContain('application/json');
    expect(sender.counters.sent).toBe(3);
    await sender.close(0);
  });

  it('002/AC-1.4: a retried batch keeps the same eventIds in the same order', async () => {
    await startCollector([{ status: 503, body: { error: 'down' } }]);
    const { sender } = build({ url: `${collector.url}/v1/events`, backoff: fast, maxBatchSize: 3 });
    for (const index of [1, 2, 3, 4]) sender.enqueue(makeEvent(index));
    await sender.flush();

    const batches = collector.batchIds();
    expect(batches).toHaveLength(3);
    expect(batches[0]).toEqual(batches[1]);
    expect(batches[0]).toEqual(ids([1, 2, 3].map(makeEvent)));
    expect(batches[2]).toEqual(ids([makeEvent(4)]));
    await sender.close(0);
  });

  it('002/AC-1.5: other 4xx drop the batch and log the reason', async () => {
    await startCollector([{ status: 400, body: { error: 'bad' } }]);
    const { sender, logger } = build({
      url: `${collector.url}/v1/events`,
      backoff: fast,
      maxBatchSize: 2,
    });
    for (const index of [1, 2, 3, 4]) sender.enqueue(makeEvent(index));
    await sender.flush();

    expect(collector.batchIds()).toEqual([ids([1, 2].map(makeEvent)), ids([3, 4].map(makeEvent))]);
    expect(logger.at('error')).toHaveLength(1);
    expect(logger.at('error')[0]?.fields).toMatchObject({ status: 400, events: 2 });
    expect(sender.counters.sent).toBe(2);
    expect(sender.counters.dropped).toBe(2);
    await sender.close(0);
  });

  it('202 with rejected events counts them and does not retry them', async () => {
    await startCollector([
      {
        status: 202,
        body: {
          accepted: 1,
          rejected: [{ index: 1, code: 'invalid_event', message: 'name must be snake_case' }],
        },
      },
    ]);
    const { sender, logger } = build({ url: `${collector.url}/v1/events`, backoff: fast });
    sender.enqueue(makeEvent(1));
    sender.enqueue(makeEvent(2));
    await sender.flush();

    expect(collector.requests).toHaveLength(1);
    expect(sender.counters).toEqual({ sent: 1, retried: 0, rejected: 1, dropped: 0 });
    const warning = logger.at('warn')[0];
    expect(warning?.fields).toMatchObject({ rejected: 1, codes: { invalid_event: 1 } });
    await sender.close(0);
  });

  it('logs never carry the user id nor event properties', async () => {
    await startCollector([
      { status: 503, body: { error: SECRET_USER } },
      {
        status: 202,
        body: {
          accepted: 0,
          rejected: [{ index: 0, code: 'invalid_event', message: SECRET_VALUE }],
        },
      },
      { status: 400, body: { error: SECRET_VALUE } },
      { destroy: true },
    ]);
    const { sender, logger } = build({
      url: `${collector.url}/v1/events`,
      backoff: fast,
      maxBatchSize: 1,
    });
    for (const index of [1, 2, 3, 4]) sender.enqueue(makeEvent(index));
    await sender.flush();
    await sender.close(100);

    expect(logger.entries.length).toBeGreaterThan(0);
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain(SECRET_USER);
    expect(logged).not.toContain(SECRET_VALUE);
    expect(logged).not.toContain(API_KEY);
  });
});
