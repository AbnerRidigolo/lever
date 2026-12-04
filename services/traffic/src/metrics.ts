import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { LeverEventMetrics } from '@lever/sdk';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';

export const EVENT_OUTCOMES = ['enqueued', 'sent', 'retried', 'dropped', 'rejected'] as const;

/** Run metrics (plan-traffic, T6): users by variant and SDK event outcomes. */
export interface TrafficMetrics {
  registry: Registry;
  users: Counter<'variant'>;
  /** Reads the SDK counters at scrape time; set once the client exists. */
  watchSdk(read: () => LeverEventMetrics | null): void;
}

export function createTrafficMetrics(): TrafficMetrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  let read: (() => LeverEventMetrics | null) | undefined;
  const last: Record<string, number> = {};

  const users = new Counter({
    name: 'lever_traffic_users_total',
    help: 'Synthetic users by the variant they got (none when unassigned)',
    labelNames: ['variant'] as const,
    registers: [registry],
  });
  new Counter({
    name: 'lever_traffic_events_total',
    help: 'Events of the run by SDK outcome (enqueued, sent, retried, dropped, rejected)',
    labelNames: ['outcome'] as const,
    registers: [registry],
    collect() {
      const events = read?.();
      if (events === null || events === undefined) return;
      for (const outcome of EVENT_OUTCOMES) {
        const delta = events[outcome] - (last[outcome] ?? 0);
        this.inc({ outcome }, Math.max(delta, 0));
        last[outcome] = events[outcome];
      }
    },
  });

  return {
    registry,
    users,
    watchSdk(next) {
      read = next;
    },
  };
}

/** `/metrics` and `/healthz` while the run lasts (AGENTS.md: every service exposes /metrics). */
export async function startMetricsServer(
  metrics: TrafficMetrics,
  port: number,
  host = '0.0.0.0',
): Promise<{ server: Server; port: number; close(): Promise<void> }> {
  const server = createServer((request, response) => {
    if (request.url === '/metrics') {
      metrics.registry
        .metrics()
        .then((body) => {
          response.writeHead(200, { 'content-type': metrics.registry.contentType }).end(body);
        })
        .catch((error: unknown) => {
          response.writeHead(500).end(String(error));
        });
      return;
    }
    if (request.url === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return {
    server,
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
