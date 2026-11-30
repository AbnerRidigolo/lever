import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import type { EventBatchResponse } from '@lever/schemas';

/** One scripted answer. `destroy` closes the socket without answering (a network error). */
export interface ScriptedResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  destroy?: boolean;
}

export interface RecordedRequest {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingMessage['headers'];
  /** Parsed JSON body (`undefined` when the body was not JSON). */
  body: unknown;
}

/**
 * A real HTTP server (real sockets, no mocked network) that records the batches it receives and
 * answers from a script, one entry per request. After the script ends it accepts every event with
 * 202, like a healthy collector (sdk-events plan, T3).
 */
export class FakeCollector {
  readonly requests: RecordedRequest[] = [];
  /** Answers for the next requests, consumed in order. */
  script: ScriptedResponse[];

  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private currentPort = 0;

  private constructor(script: ScriptedResponse[]) {
    this.script = [...script];
    this.server = createServer((request, response) => {
      this.handle(request, response);
    });
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => {
        this.sockets.delete(socket);
      });
    });
  }

  static async start(script: ScriptedResponse[] = []): Promise<FakeCollector> {
    const fake = new FakeCollector(script);
    await new Promise<void>((resolve) => {
      fake.server.listen(0, '127.0.0.1', resolve);
    });
    fake.currentPort = (fake.server.address() as AddressInfo).port;
    return fake;
  }

  get url(): string {
    return `http://127.0.0.1:${this.currentPort}`;
  }

  /** Event ids of each batch received, in order. */
  batchIds(): string[][] {
    return this.requests.map((request) => {
      const events = (request.body as { events?: { eventId: string }[] } | undefined)?.events ?? [];
      return events.map((event) => event.eventId);
    });
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = undefined;
      }
      this.requests.push({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body,
      });

      const scripted = this.script.shift();
      if (scripted?.destroy) {
        request.socket.destroy();
        return;
      }
      const events = (body as { events?: unknown[] } | undefined)?.events ?? [];
      const status = scripted?.status ?? 202;
      const payload: unknown =
        scripted?.body ??
        (status === 202
          ? ({ accepted: events.length, rejected: [] } satisfies EventBatchResponse)
          : { error: 'scripted' });
      response.writeHead(status, { 'content-type': 'application/json', ...scripted?.headers });
      response.end(JSON.stringify(payload));
    });
  }
}
