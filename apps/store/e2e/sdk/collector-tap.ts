import { createServer, request, type IncomingMessage } from 'node:http';

// Recording proxy between the store and the collector (store-002 T6). It forwards every request
// unchanged and keeps the events of each accepted `POST /v1/events`, for the E2E to read from
// `GET /__events`. Synthetic data only: the collector itself validates the events.

const port = Number(process.env.TAP_PORT ?? '4104');
const upstream = new URL(process.env.TAP_UPSTREAM ?? 'http://127.0.0.1:4103');

const recorded: unknown[] = [];

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

const server = createServer((req, res) => {
  void (async () => {
    if (req.url === '/__events') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(recorded));
      return;
    }
    if (req.url === '/__health') {
      res.writeHead(200).end('ok');
      return;
    }

    const body = await readBody(req);
    const forward = request(
      {
        host: upstream.hostname,
        port: upstream.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: upstream.host },
      },
      (answer) => {
        if (req.url === '/v1/events' && answer.statusCode === 202) {
          try {
            const parsed: unknown = JSON.parse(body.toString('utf8'));
            if (typeof parsed === 'object' && parsed !== null && 'events' in parsed) {
              const events: unknown = parsed.events;
              if (Array.isArray(events)) {
                for (const event of events as unknown[]) recorded.push(event);
              }
            }
          } catch {
            // A malformed body is the collector's to refuse; nothing to record.
          }
        }
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on('error', () => {
      res.writeHead(502).end();
    });
    forward.end(body);
  })();
});

server.listen(port, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    process.exit(0);
  });
}
