import type { BronzeEventRecord } from '@lever/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTrafficClient } from '../src/client.js';
import { runSdkDriver } from '../src/drivers/sdk.js';
import { buildReport, type TrafficReport } from '../src/report.js';
import { parseCheckoutScenario } from '../src/scenario.js';
import { scenarioInput } from './fixtures.js';
import { startStack, type TestStack } from './stack.js';

// Real generator -> SDK -> collector -> bronze (plan-traffic, T4 and D8). The exposures depend on
// the author's assignment: until it exists `getVariant` returns null, so only the pre-period
// history flows here; `test/author` checks both variants once it does.

let stack: TestStack;
let report: TrafficReport;
let bronze: BronzeEventRecord[];

beforeAll(async () => {
  stack = await startStack();
  const scenario = parseCheckoutScenario(scenarioInput({ users: 1000, seed: 9 }));
  const client = createTrafficClient({
    apiKey: stack.apiKey,
    decisionUrl: stack.decision.url,
    collectorUrl: stack.collector.url,
  });
  expect(await client.ready({ timeoutMs: 10_000 })).toBe('ready');
  const result = await runSdkDriver(scenario, client, { flushEveryUsers: 200 });
  report = buildReport(scenario, result, client.getMetrics().events);
  bronze = await stack.drainBronze();
}, 300_000);

afterAll(async () => {
  await stack.close();
});

describe('generator to collector and bronze', () => {
  it('002/AC-9.1: 1,000 synthetic users reach the bronze through the sdk and the collector', () => {
    const tracked = Object.values(report.events.tracked).reduce((a, b) => a + b, 0);
    expect(tracked).toBeGreaterThan(0);
    const tracks = bronze.filter((record) => record.event.type === 'track');
    expect(tracks).toHaveLength(tracked);
    for (const record of tracks) expect(record.event.userId).toMatch(/^syn_9_\d+$/);
    const users = new Set(bronze.map((record) => record.event.userId));
    expect(users.size).toBeGreaterThan(0);
    expect(report.users.total).toBe(1000);
    expect(report.sdk?.sent).toBe(report.sdk?.enqueued);
  });

  it('002/AC-9.1: exposures in the bronze match the report per variant', () => {
    const exposures: Record<string, number> = {};
    for (const record of bronze) {
      if (record.event.type !== 'exposure') continue;
      expect(record.event.experimentKey).toBe('checkout-layout');
      exposures[record.event.variantKey] = (exposures[record.event.variantKey] ?? 0) + 1;
    }
    expect(exposures).toEqual(report.users.byVariant);
  });

  it('002/AC-9.1: no event is rejected by the collector', () => {
    expect(report.sdk?.rejected).toBe(0);
    expect(report.sdk?.dropped).toBe(0);
    // The collector was stopped by drainBronze; its counters are gone, so check the bronze total.
    expect(bronze).toHaveLength(report.sdk?.enqueued ?? -1);
  });
});
