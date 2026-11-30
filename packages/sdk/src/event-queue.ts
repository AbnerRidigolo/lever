import { MAX_BATCH_BYTES, type CollectorEvent } from '@lever/schemas';

/** Bytes of `{"events":[` and `]}` around the serialized events of a batch. */
const BATCH_WRAPPER_BYTES = Buffer.byteLength(JSON.stringify({ events: [] }));

function measure(event: CollectorEvent): number {
  return Buffer.byteLength(JSON.stringify(event));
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
 * - Each event is serialized once, at `push`, and its size is kept next to it. `takeBatch` uses
 *   those sizes to build batches whose `{ "events": [...] }` body never passes `MAX_BATCH_BYTES`.
 * - `takeBatch` removes the batch from the queue (it is "in flight"); `unshift` puts it back in the
 *   same order after a failed send. Together with the queue bound, memory is limited to
 *   `maxSize` queued events plus the one batch in flight.
 *
 * The queue never throws.
 */
export class EventQueue {
  private items: { event: CollectorEvent; bytes: number }[] = [];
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

  /** Events discarded so far: overflow of the queue or events too large for any batch. */
  get dropped(): number {
    return this.droppedCount;
  }

  /** True when the event alone would not fit in a batch, so the collector would answer 413. */
  isTooLarge(event: CollectorEvent): boolean {
    return BATCH_WRAPPER_BYTES + measure(event) > MAX_BATCH_BYTES;
  }

  push(event: CollectorEvent): void {
    this.items.push({ event, bytes: measure(event) });
    this.trimOldest();
  }

  /**
   * Removes and returns the longest prefix with at most `maxEvents` events whose serialized
   * `{ "events": [...] }` body fits in `MAX_BATCH_BYTES`. Returns an empty array only when the
   * queue is empty. An event that does not fit even alone is dropped and counted (the client
   * rejects those through `isTooLarge`; this keeps the queue from ever stalling on one).
   */
  takeBatch(maxEvents: number): CollectorEvent[] {
    const limit = Math.max(1, Math.floor(maxEvents));
    for (let first = this.items[this.head]; first; first = this.items[this.head]) {
      if (BATCH_WRAPPER_BYTES + first.bytes <= MAX_BATCH_BYTES) break;
      this.head += 1;
      this.droppedCount += 1;
    }

    let bytes = BATCH_WRAPPER_BYTES;
    let end = this.head;
    for (let item = this.items[end]; item && end - this.head < limit; item = this.items[end]) {
      // One comma separates this event from the previous one.
      const next = bytes + item.bytes + (end > this.head ? 1 : 0);
      if (next > MAX_BATCH_BYTES) break;
      bytes = next;
      end += 1;
    }

    const batch = this.items.slice(this.head, end).map((item) => item.event);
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
