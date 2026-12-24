import type { ServerResponse } from 'node:http';

import type { ChatStreamEvent } from '@lever/schemas';

/** Serializes an event in the Server-Sent Events wire format. */
export function formatChatEvent(event: ChatStreamEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data ?? {})}\n\n`;
}

/** A comment: clients ignore it, and it stops proxies from closing a quiet connection. */
const KEEP_ALIVE = ': keep-alive\n\n';

/** One answer of the chat as a stream: headers at once, comments while it waits, then events. */
export class ChatStream {
  /** Aborted when the client leaves before the end. */
  readonly disconnected: AbortSignal;
  private readonly response: ServerResponse;
  private readonly timer: NodeJS.Timeout;
  private ended: Promise<void> | undefined;

  constructor(
    response: ServerResponse,
    options: { keepAliveMs: number; disconnectReason: () => Error },
  ) {
    this.response = response;
    const controller = new AbortController();
    this.disconnected = controller.signal;
    response.on('close', () => {
      clearInterval(this.timer);
      if (!response.writableEnded) controller.abort(options.disconnectReason());
    });
    // The client left while the run was being admitted: `close` was already emitted.
    if (response.destroyed) controller.abort(options.disconnectReason());
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      // One stream per question: an idle connection would only delay the shutdown.
      connection: 'close',
      'x-accel-buffering': 'no',
    });
    response.write(KEEP_ALIVE);
    this.timer = setInterval(() => {
      response.write(KEEP_ALIVE);
    }, options.keepAliveMs);
  }

  /**
   * Sends the last events and ends the stream; only the first call counts. Settles once they
   * were handed to the socket or the client left, so the shutdown does not cut them.
   */
  end(events: readonly ChatStreamEvent[]): Promise<void> {
    this.ended ??= new Promise((resolve) => {
      clearInterval(this.timer);
      // The client already left: there is nobody to write to.
      if (this.response.destroyed) {
        resolve();
        return;
      }
      this.response.once('close', resolve);
      this.response.end(events.map(formatChatEvent).join(''), () => {
        resolve();
      });
    });
    return this.ended;
  }
}
