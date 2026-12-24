import { Writable } from 'node:stream';

import type { FastifyBaseLogger } from 'fastify';
import pino from 'pino';

/** A pino logger whose lines are kept, parsed, in `lines`. */
export function captureLogger(): { logger: FastifyBaseLogger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      callback();
    },
  });
  return { logger: pino({ level: 'debug' }, stream), lines };
}
