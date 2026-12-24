import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubReply {
  status?: number;
  body: unknown;
}

export interface StubRequest {
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

export interface AnthropicStub {
  baseUrl: string;
  requests: StubRequest[];
  /** Replies in order; `'hang'` never answers and `'drop'` closes the connection. The last one repeats. */
  reply: (...replies: (StubReply | 'hang' | 'drop')[]) => void;
  close: () => Promise<void>;
}

/** Local HTTP server that imitates `POST /v1/messages`. No test calls the real API. */
export async function startAnthropicStub(): Promise<AnthropicStub> {
  const requests: StubRequest[] = [];
  let queue: (StubReply | 'hang' | 'drop')[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next === 'hang') return;
      if (next === 'drop') {
        request.socket.destroy();
        return;
      }
      response.writeHead(next?.status ?? 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(next?.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    reply: (...replies) => {
      requests.length = 0;
      queue = replies;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

/** A successful body of the Messages API. */
export function messageBody(
  content: unknown[],
  overrides: { stop_reason?: string; usage?: Record<string, number | null> } = {},
): Record<string, unknown> {
  return {
    id: 'msg_fictitious',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: overrides.stop_reason ?? 'end_turn',
    stop_sequence: null,
    usage: overrides.usage ?? { input_tokens: 10, output_tokens: 5 },
  };
}
