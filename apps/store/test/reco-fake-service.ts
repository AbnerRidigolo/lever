import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll } from 'vitest';

export interface RecordedRequest {
  headers: IncomingMessage['headers'];
  body: unknown;
}

export type FakeHandler = (request: RecordedRequest, response: ServerResponse) => void;

/** A real HTTP server standing in for the recommendation service, one per test file. */
export function startFakeRecoService(): {
  url: () => string;
  requests: RecordedRequest[];
  handle: (handler: FakeHandler) => void;
} {
  const requests: RecordedRequest[] = [];
  const pending = new Set<ServerResponse>();
  let handler: FakeHandler = (_request, response) => response.writeHead(500).end();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const recorded = {
        headers: req.headers,
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
      };
      requests.push(recorded);
      pending.add(res);
      res.on('close', () => pending.delete(res));
      handler(recorded, res);
    });
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    for (const res of pending) res.destroy();
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  return {
    url: () => `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    handle: (next) => {
      handler = next;
      requests.length = 0;
    },
  };
}

export function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
