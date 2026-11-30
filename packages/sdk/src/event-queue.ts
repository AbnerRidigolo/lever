import { MAX_BATCH_BYTES, type CollectorEvent } from '@lever/schemas';

/** Bytes of `{"events":[` and `]}` around the serialized events of a batch. */
const BATCH_WRAPPER_BYTES = Buffer.byteLength(JSON.stringify({ events: [] }));

function measure(event: CollectorEvent): number {
  return Buffer.byteLength(JSON.stringify(event));
}

interface QueueItem {
  event: CollectorEvent;
  bytes: number;
}

export interface EventQueueOptions {
  /** Maximum number of events waiting in the queue. */
  maxSize: number;
}

/**
 * Bounded FIFO of collector events (sdk-events plan, D4).
 *
 * - When full, `push` drops the oldest event and counts it in `dropped`, so memory stays bounded
 *   during a long collector outage.
 * - Each event is serialized once, at `push` (which rejects an event too large for any batch), and its size is kept next to it. `takeBatch` uses
 *   those sizes to build batches whose `{ "events": [...] }` body never passes `MAX_BATCH_BYTES`.
 * - `takeBatch` removes the batch from the queue (it is "in flight"); `unshift` puts it back in the
 *   same order after a failed send. Together with the queue bound, memory is limited to
 *   `maxSize` queued events plus the one batch in flight.
 *
 * The queue never throws.
 */
export class EventQueue {
  /** Slots before `head` are set to `undefined` so dropped and taken events can be collected. */
  private items: (QueueItem | undefined)[] = [];
  /** Index of the oldest item; avoids an O(n) `shift` on every drop or batch. */
  private head = 0;
  private droppedCount = 0;
  private readonly maxSize: number;

  constructor(options: EventQueueOptions) {
    this.maxSize = Math.max(1, Math.floor(options.maxSize));
  }

  /** Events waiting in the queue (not counting a batch in flight). */
  get size(): number {
    return this.items.length - this.head;
  }

  /** Events discarded because the queue overflowed (too-large pushes are not counted here). */
  get dropped(): number {
    return this.droppedCount;
  }

  /** True when the event alone would not fit in a batch, so the collector would answer 413. */
  isTooLarge(event: CollectorEvent): boolean {
    return BATCH_WRAPPER_BYTES + measure(event) > MAX_BATCH_BYTES;
  }

  /**
   * Queues the event. Returns `'too_large'` (and queues nothing, without counting a drop: the
   * caller counts it) when the event alone would not fit in a batch, so the queue holds only
   * events that can always be sent.
   */
  push(event: CollectorEvent): 'queued' | 'too_large' {
    const bytes = measure(event);
    if (BATCH_WRAPPER_BYTES + bytes > MAX_BATCH_BYTES) return 'too_large';
    this.items.push({ event, bytes });
    this.trimOldest();
    return 'queued';
  }

  /**
   * Removes and returns the longest prefix with at most `maxEvents` events whose serialized
   * `{ "events": [...] }` body fits in `MAX_BATCH_BYTES`. Returns an empty array only when the
   * queue is empty: `push` guarantees every queued event fits in a batch on its own.
   */
  takeBatch(maxEvents: number): CollectorEvent[] {
    const limit = Math.max(1, Math.floor(maxEvents));
    let bytes = BATCH_WRAPPER_BYTES;
    let end = this.head;
    for (let item = this.items[end]; item && end - this.head < limit; item = this.items[end]) {
      // One comma separates this event from the previous one.
      const next = bytes + item.bytes + (end > this.head ? 1 : 0);
      if (next > MAX_BATCH_BYTES) break;
      bytes = next;
      end += 1;
    }

    const batch: CollectorEvent[] = [];
    for (let index = this.head; index < end; index += 1) {
      const item = this.items[index];
      if (item) batch.push(item.event);
      this.items[index] = undefined;
    }
    this.head = end;
    this.compact();
    return batch;
  }

  /**
   * Puts an unsent batch back in front of the queue, in the same order. If the queue would pass
   * `maxSize`, the oldest events (the front of the batch) are dropped and counted.
   */
  unshift(batch: CollectorEvent[]): void {
    if (batch.length === 0) return;
    const restored = batch.map((event) => ({ event, bytes: measure(event) }));
    this.items = [...restored, ...this.items.slice(this.head)];
    this.head = 0;
    this.trimOldest();
  }

  private trimOldest(): void {
    const overflow = this.size - this.maxSize;
    if (overflow > 0) {
      for (let index = this.head; index < this.head + overflow; index += 1) {
        this.items[index] = undefined;
      }
      this.head += overflow;
      this.droppedCount += overflow;
      this.compact();
    }
  }

  private compact(): void {
    if (this.head === this.items.length) {
      this.items = [];
      this.head = 0;
    } else if (this.head > 1_024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
  }
}
