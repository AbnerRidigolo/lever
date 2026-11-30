import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Inside the package so the compiled files resolve @lever/schemas from its node_modules.
const OUT = join(ROOT, 'node_modules', '.cache', 'event-sender-process');

const SCRIPT = `
import { Backoff } from './backoff.js';
import { EventQueue } from './event-queue.js';
import { EventSender } from './event-sender.js';

const queue = new EventQueue({ maxSize: 100 });
const sender = new EventSender({
  url: process.argv[2],
  apiKey: 'lvr_dev_child',
  queue,
  maxBatchSize: 10,
  flushIntervalMs: 60_000,
  backoff: new Backoff({ initialDelayMs: 50, maxDelayMs: 100 }, () => 1),
  logger: {
    debug() {},
    info() {},
    warn: (fields, message) => console.log(JSON.stringify({ message, ...fields })),
    error: (fields, message) => console.log(JSON.stringify({ message, ...fields })),
  },
});
sender.start();
sender.enqueue({
  type: 'track',
  eventId: '00000000-0000-4000-8000-000000000001',
  name: 'purchase',
  userId: 'u',
  timestamp: '2026-01-01T00:00:00.000Z',
  properties: {},
  sdk: { name: '@lever/sdk', version: '0.1.0' },
});
const result = await sender.close(400);
console.log('RESULT ' + JSON.stringify(result));
`;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
    server.on('error', reject);
  });
}

describe('event sender in a real process', () => {
  beforeAll(() => {
    mkdirSync(OUT, { recursive: true });
    execFileSync(
      join(ROOT, 'node_modules', '.bin', 'tsc'),
      [
        '-p',
        'tsconfig.build.json',
        '--outDir',
        OUT,
        '--declaration',
        'false',
        '--declarationMap',
        'false',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );
    writeFileSync(join(OUT, 'close-script.mjs'), SCRIPT);
  }, 60_000);

  it('close() with the collector down keeps the process alive, then reports the unsent events', async () => {
    const port = await freePort();
    const child = spawnSync(
      process.execPath,
      [join(OUT, 'close-script.mjs'), `http://127.0.0.1:${port}/v1/events`],
      {
        encoding: 'utf8',
        timeout: 15_000,
      },
    );
    expect(child.stdout).toContain('closed with events that were not sent');
    expect(child.stdout).toContain('RESULT {"unsent":1}');
    expect(child.status).toBe(0);
  });
});
