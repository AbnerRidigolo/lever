import { MAX_BATCH_BYTES, type CollectorEvent, type TrackEvent } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import { EventQueue } from '../src/event-queue.js';

function makeEvent(index: number, valueLength = 0): TrackEvent {
  return {
    type: 'track',
    eventId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: 'purchase',
    userId: `user-${index}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    properties: valueLength > 0 ? { note: 'x'.repeat(valueLength) } : {},
    sdk: { name: '@lever/sdk', version: '0.1.0' },
  };
}

function ids(events: CollectorEvent[]): string[] {
  return events.map((event) => event.eventId);
}

describe('event queue (002 US-1)', () => {
  it('002/AC-1.6: a full queue drops the oldest events and counts them', () => {
    const queue = new EventQueue({ maxSize: 3 });
    const events = [1, 2, 3, 4, 5].map((index) => makeEvent(index));
    for (const event of events) queue.push(event);

    expect(queue.size).toBe(3);
    expect(queue.dropped).toBe(2);
    expect(ids(queue.takeBatch(10))).toEqual(ids(events.slice(2)));
  });

  it('002/AC-1.3: batches hold at most maxBatchSize events in order', () => {
    const queue = new EventQueue({ maxSize: 100 });
    const events = Array.from({ length: 25 }, (_, index) => makeEvent(index));
    for (const event of events) queue.push(event);

    const first = queue.takeBatch(10);
    const second = queue.takeBatch(10);
    const third = queue.takeBatch(10);
    expect([first.length, second.length, third.length]).toEqual([10, 10, 5]);
    expect(ids([...first, ...second, ...third])).toEqual(ids(events));
    expect(queue.size).toBe(0);
    expect(queue.takeBatch(10)).toEqual([]);
  });

  it('batches never exceed MAX_BATCH_BYTES when serialized', () => {
    const queue = new EventQueue({ maxSize: 1_000 });
    const events = Array.from({ length: 450 }, (_, index) => makeEvent(index, 1_000));
    for (const event of events) queue.push(event);

    const taken: CollectorEvent[] = [];
    let batches = 0;
    for (;;) {
      const batch = queue.takeBatch(500);
      if (batch.length === 0) break;
      batches += 1;
      expect(Buffer.byteLength(JSON.stringify({ events: batch }))).toBeLessThanOrEqual(
        MAX_BATCH_BYTES,
      );
      taken.push(...batch);
    }
    expect(batches).toBeGreaterThan(1);
    expect(ids(taken)).toEqual(ids(events));
    expect(queue.dropped).toBe(0);
  });

  it('fills a batch up to the exact byte limit, counting wrapper and comma', () => {
    const wrapper = Buffer.byteLength(JSON.stringify({ events: [] }));
    // Two events and one comma fill the limit exactly.
    const target = (MAX_BATCH_BYTES - wrapper - 1) / 2;
    const base = Buffer.byteLength(JSON.stringify(makeEvent(1, 1)));
    const sized = (index: number): TrackEvent => {
      const event = makeEvent(index, 1);
      event.properties = { note: 'x'.repeat(1 + target - base) };
      return event;
    };
    expect(Number.isInteger(target)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(sized(1)))).toBe(target);

    const queue = new EventQueue({ maxSize: 10 });
    for (let index = 1; index <= 3; index += 1) queue.push(sized(index));
    const batch = queue.takeBatch(500);
    expect(batch).toHaveLength(2);
    expect(Buffer.byteLength(JSON.stringify({ events: batch }))).toBe(MAX_BATCH_BYTES);
    expect(queue.takeBatch(500)).toHaveLength(1);
  });

  it('splits a batch that is exactly one byte over the limit', () => {
    const wrapper = Buffer.byteLength(JSON.stringify({ events: [] }));
    const target = (MAX_BATCH_BYTES - wrapper - 1) / 2 + 1;
    const base = Buffer.byteLength(JSON.stringify(makeEvent(1, 1)));
    const queue = new EventQueue({ maxSize: 10 });
    for (let index = 1; index <= 2; index += 1) {
      const event = makeEvent(index, 1);
      event.properties = { note: 'x'.repeat(1 + target - base) };
      expect(Buffer.byteLength(JSON.stringify(event))).toBe(target);
      queue.push(event);
    }
    expect(queue.takeBatch(500)).toHaveLength(1);
    expect(queue.takeBatch(500)).toHaveLength(1);
    expect(queue.takeBatch(500)).toHaveLength(0);
  });

  it('a single event larger than the byte limit is reported as too large', () => {
    const queue = new EventQueue({ maxSize: 10 });
    const huge = makeEvent(1, MAX_BATCH_BYTES);
    expect(queue.isTooLarge(huge)).toBe(true);
    expect(queue.isTooLarge(makeEvent(2, 1_000))).toBe(false);
  });

  it('push rejects a too-large event without queueing or counting it', () => {
    const queue = new EventQueue({ maxSize: 10 });
    const small = makeEvent(2);
    expect(queue.push(makeEvent(1, MAX_BATCH_BYTES))).toBe('too_large');
    expect(queue.push(small)).toBe('queued');

    expect(queue.size).toBe(1);
    expect(queue.dropped).toBe(0);
    expect(ids(queue.takeBatch(10))).toEqual(ids([small]));
  });

  it('002/AC-1.4: unshift puts a failed batch back in front in the same order', () => {
    const queue = new EventQueue({ maxSize: 100 });
    const events = Array.from({ length: 6 }, (_, index) => makeEvent(index));
    for (const event of events) queue.push(event);

    const batch = queue.takeBatch(4);
    queue.push(makeEvent(99));
    queue.unshift(batch);

    expect(queue.size).toBe(7);
    expect(queue.dropped).toBe(0);
    const retry = queue.takeBatch(4);
    expect(ids(retry)).toEqual(ids(batch));
    expect(retry).toEqual(batch);
  });

  it('002/AC-1.6: unshift drops the oldest events when the batch does not fit', () => {
    const queue = new EventQueue({ maxSize: 4 });
    const events = Array.from({ length: 4 }, (_, index) => makeEvent(index));
    for (const event of events) queue.push(event);

    const batch = queue.takeBatch(3);
    queue.push(makeEvent(10));
    queue.push(makeEvent(11));
    queue.push(makeEvent(12));
    // Queue holds [3, 10, 11, 12]; restoring [0, 1, 2] overflows by 3.
    queue.unshift(batch);

    expect(queue.size).toBe(4);
    expect(queue.dropped).toBe(3);
    expect(ids(queue.takeBatch(10))).toEqual(
      ids([makeEvent(3), makeEvent(10), makeEvent(11), makeEvent(12)]),
    );
  });

  it('releases dropped and taken events eagerly and keeps order across compaction', () => {
    const live = (queue: EventQueue): number =>
      (queue as unknown as { items: unknown[] }).items.filter((item) => item !== undefined).length;
    const queue = new EventQueue({ maxSize: 2_000 });
    const events = Array.from({ length: 5_000 }, (_, index) => makeEvent(index));
    for (const event of events) queue.push(event);

    expect(queue.size).toBe(2_000);
    expect(queue.dropped).toBe(3_000);
    expect(live(queue)).toBe(2_000);

    const batch = queue.takeBatch(500);
    expect(live(queue)).toBe(1_500);
    queue.unshift(batch.slice(100));
    expect(queue.size).toBe(1_900);
    expect(live(queue)).toBe(1_900);

    expect(ids(queue.takeBatch(500))).toEqual(ids(events.slice(3_100, 3_600)));
    const rest: CollectorEvent[] = [];
    for (let next = queue.takeBatch(500); next.length > 0; next = queue.takeBatch(500)) {
      rest.push(...next);
    }
    expect(ids(rest)).toEqual(ids(events.slice(3_600)));
    expect(live(queue)).toBe(0);
  });
});
