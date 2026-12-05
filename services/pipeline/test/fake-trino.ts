import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/** Next page for a request, given its body (the SQL on the first page) and the server base URL. */
export type PageFor = (body: string, base: string, index: number) => unknown;

let server: Server | undefined;

/**
 * Local HTTP server standing in for Trino (no real Trino in unit and integration tests). When
 * `pages` returns an array, the n-th request gets its n-th item; otherwise the value is the page.
 */
export async function fakeTrino(
  pages: PageFor,
  status = 200,
): Promise<{ url: string; seen: SeenRequest[] }> {
  await closeFakeTrino();
  const seen: SeenRequest[] = [];
  let index = 0;
  let base = '';
  const current = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      const result = pages(body, base, index);
      const page: unknown = Array.isArray(result) ? (result as unknown[])[index] : result;
      index += 1;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(page));
    });
  });
  server = current;
  await new Promise<void>((resolve) => {
    current.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${String((current.address() as AddressInfo).port)}`;
  return { url: base, seen };
}

export async function closeFakeTrino(): Promise<void> {
  const current = server;
  server = undefined;
  if (current === undefined) return;
  await new Promise<void>((resolve) => {
    current.close(() => {
      resolve();
    });
  });
}
