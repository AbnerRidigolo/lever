import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { TrafficRunError } from '../src/drivers/sdk.js';
import { loadTrafficEnv } from '../src/env.js';
import { createTrafficMetrics, startMetricsServer } from '../src/metrics.js';
import { parseCliArgs, runTraffic, writeReport, type RunDeps } from '../src/run.js';
import { parseCheckoutScenario } from '../src/scenario.js';
import { FakeLeverClient } from './fake-client.js';
import { scenarioInput } from './fixtures.js';

const logger = pino({ level: 'silent' });
const env = loadTrafficEnv({ LEVER_API_KEY: 'lvr_dev_test' });
const scenario = parseCheckoutScenario(scenarioInput({ users: 100 }));
const alternate = (user: { id: string }): string =>
  Number(user.id.split('_')[2]) % 2 === 0 ? 'one-page' : 'multi-step';

function fakeReady(client: FakeLeverClient, ready = 'ready'): NonNullable<RunDeps['createClient']> {
  return () => Object.assign(client, { ready: () => Promise.resolve(ready) });
}

describe('parseCliArgs', () => {
  it('reads the scenario, mode and report, with sdk as the default mode', () => {
    expect(parseCliArgs(['--scenario', 'a.json'])).toEqual({ scenario: 'a.json', mode: 'sdk' });
    expect(
      parseCliArgs(['--', '--scenario=a.json', '--mode', 'store', '--report', 'r.json']),
    ).toEqual({ scenario: 'a.json', mode: 'store', report: 'r.json' });
  });

  it('rejects unknown, missing and invalid arguments', () => {
    expect(() => parseCliArgs(['--users', '3'])).toThrow(/unknown argument/);
    expect(() => parseCliArgs(['--scenario'])).toThrow(/missing value/);
    expect(() => parseCliArgs(['--scenario', 'a', '--mode', 'browser'])).toThrow(/--mode/);
    expect(() => parseCliArgs([])).toThrow(/--scenario/);
  });
});

describe('runTraffic', () => {
  it('runs the sdk mode and counts users per variant in the metrics', async () => {
    const metrics = createTrafficMetrics();
    const client = new FakeLeverClient(alternate);
    const report = await runTraffic(scenario, 'sdk', {
      env,
      logger,
      metrics,
      createClient: fakeReady(client),
    });
    expect(report.mode).toBe('sdk');
    expect(report.users.byVariant).toEqual({ 'one-page': 50, 'multi-step': 50 });

    const server = await startMetricsServer(metrics, 0, '127.0.0.1');
    try {
      const text = await (await fetch(`http://127.0.0.1:${String(server.port)}/metrics`)).text();
      expect(text).toContain('lever_traffic_users_total{variant="one-page"} 50');
      expect(text).toContain('lever_traffic_events_total{outcome="sent"}');
      expect(text).toContain('lever_traffic_events_total{outcome="dropped"} 0');
      expect((await fetch(`http://127.0.0.1:${String(server.port)}/healthz`)).ok).toBe(true);
      expect((await fetch(`http://127.0.0.1:${String(server.port)}/other`)).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('fails and closes the client when the sdk is not ready', async () => {
    const client = new FakeLeverClient(alternate);
    await expect(
      runTraffic(scenario, 'sdk', {
        env,
        logger,
        metrics: createTrafficMetrics(),
        createClient: fakeReady(client, 'unauthorized'),
      }),
    ).rejects.toThrow(/not ready: unauthorized/);
    expect(client.closed).toBe(true);
  });

  it('runs the store mode with the store url and reports the orders', async () => {
    await expect(
      runTraffic(scenario, 'store', { env, logger, metrics: createTrafficMetrics() }),
    ).rejects.toThrow(TrafficRunError);
    const report = await runTraffic(scenario, 'store', {
      env: { ...env, LEVER_STORE_URL: 'http://store.test' },
      logger,
      metrics: createTrafficMetrics(),
      storeDriver: (_scenario, url, options) => {
        expect(url).toBe('http://store.test');
        options?.onUser?.('one-page');
        return Promise.resolve({
          usersByVariant: { 'one-page': 1 },
          unassignedUsers: 99,
          tracked: {},
          ordersPlaced: 1,
        });
      },
    });
    expect(report.mode).toBe('store');
    expect(report.sdk).toBeNull();
    expect(report.store).toEqual({ ordersPlaced: 1 });
  });

  it('writes the report to a file when asked', async () => {
    const client = new FakeLeverClient(alternate);
    const report = await runTraffic(scenario, 'sdk', {
      env,
      logger,
      metrics: createTrafficMetrics(),
      createClient: fakeReady(client),
    });
    const path = join(await mkdtemp(join(tmpdir(), 'traffic-')), 'report.json');
    const text = await writeReport(report, path);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(report);
    expect(await writeReport(report, undefined)).toBe(text);
  });
});
