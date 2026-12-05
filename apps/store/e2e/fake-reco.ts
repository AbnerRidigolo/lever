import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

// Stand-in for the recommendation service in the stub E2E (store-003 T7). It answers
// `POST /v1/recommendations` with the first products of the seeded catalog, and `POST /__mode`
// switches it between `up` and `down` (503), so a test can take it off the air. Answers carry
// `fallback: null`, so the store never caches them as a popularity list.

const port = Number(process.env.FAKE_RECO_PORT ?? '4105');
let mode: 'up' | 'down' = 'up';

const PRODUCTS = ['prd-0003', 'prd-0005', 'prd-0008', 'prd-0013'];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

const server = createServer((req, res) => {
  void (async () => {
    const body = await readBody(req);
    if (req.url === '/__health') {
      res.writeHead(200).end('ok');
      return;
    }
    if (req.url === '/__mode' && req.method === 'POST') {
      mode = body.trim() === 'down' ? 'down' : 'up';
      res.writeHead(204).end();
      return;
    }
    if (req.url === '/v1/recommendations' && req.method === 'POST') {
      if (mode === 'down') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'unavailable', message: 'fake service down' } }));
        return;
      }
      const request = JSON.parse(body) as { contextProductId?: string };
      const items = PRODUCTS.filter((id) => id !== request.contextProductId).map(
        (productId, index) => ({ productId, score: 1 - index / 10, position: index + 1 }),
      );
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          recommendationId: randomUUID(),
          modelVersion: 'e2e-v1',
          fallback: null,
          items,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  })();
});

server.listen(port, '127.0.0.1');
