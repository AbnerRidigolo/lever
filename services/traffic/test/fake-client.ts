import type { EventProperties, UserContext } from '@lever/schemas';
import type { LeverEventMetrics } from '@lever/sdk';

import type { DriverClient } from '../src/drivers/sdk.js';

export interface FakeCall {
  kind: 'getVariant' | 'track';
  name: string;
  userId: string;
  properties?: EventProperties | undefined;
}

/** In-memory `LeverClient` double: records calls, assigns with `assign`, counts like the SDK. */
export class FakeLeverClient implements DriverClient {
  readonly calls: FakeCall[] = [];
  closed = false;
  flushes = 0;
  /** Drops this many events on the next flush, as a full queue would. */
  dropOnFlush = 0;
  readonly events: LeverEventMetrics = {
    enqueued: 0,
    sent: 0,
    retried: 0,
    dropped: 0,
    rejected: 0,
    queueSize: 0,
  };

  constructor(private readonly assign: (user: UserContext) => string | null) {}

  getVariant(key: string, user: UserContext): string | null {
    const variant = this.assign(user);
    this.calls.push({ kind: 'getVariant', name: key, userId: user.id });
    if (variant !== null) this.enqueue();
    return variant;
  }

  track(name: string, user: UserContext, properties?: EventProperties): void {
    this.calls.push({ kind: 'track', name, userId: user.id, properties });
    this.enqueue();
  }

  flush(): Promise<void> {
    this.flushes += 1;
    const dropped = Math.min(this.dropOnFlush, this.events.queueSize);
    this.dropOnFlush = 0;
    this.events.dropped += dropped;
    this.events.sent += this.events.queueSize - dropped;
    this.events.queueSize = 0;
    return Promise.resolve();
  }

  getMetrics(): { events: LeverEventMetrics | null } {
    return { events: { ...this.events } };
  }

  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
  }

  private enqueue(): void {
    this.events.enqueued += 1;
    this.events.queueSize += 1;
  }
}
