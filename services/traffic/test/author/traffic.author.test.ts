import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTrafficClient } from '../../src/client.js';
import { runSdkDriver } from '../../src/drivers/sdk.js';
import { buildReport, type TrafficReport } from '../../src/report.js';
import { parseCheckoutScenario } from '../../src/scenario.js';
import { scenarioInput } from '../fixtures.js';
import { startStack, type TestStack } from '../stack.js';

let stack: TestStack;
let report: TrafficReport;
let exposures: Record<string, number>;

beforeAll(async () => {
  stack = await startStack();
  const scenario = parseCheckoutScenario(scenarioInput({ users: 1000, seed: 10 }));
  const client = createTrafficClient({
    apiKey: stack.apiKey,
    decisionUrl: stack.decision.url,
    collectorUrl: stack.collector.url,
  });
  await client.ready({ timeoutMs: 10_000 });
  report = buildReport(scenario, await runSdkDriver(scenario, client), client.getMetrics().events);
  exposures = {};
  for (const record of await stack.drainBronze()) {
    if (record.event.type === 'exposure') {
      exposures[record.event.variantKey] = (exposures[record.event.variantKey] ?? 0) + 1;
    }
  }
});

afterAll(async () => {
  await stack.close();
});

describe('generator with the author assignment', () => {
  it('002/AC-9.1: every synthetic user is exposed to one of the two variants', () => {
    expect(report.users.unassigned).toBe(0);
    expect(Object.keys(report.users.byVariant).sort()).toEqual(['multi-step', 'one-page']);
    expect(exposures).toEqual(report.users.byVariant);
  });
});
