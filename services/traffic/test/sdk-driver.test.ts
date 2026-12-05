import { describe, expect, it } from 'vitest';

import { runSdkDriver, TrafficRunError } from '../src/drivers/sdk.js';
import { buildReport, trafficReportSchema } from '../src/report.js';
import { parseCheckoutScenario } from '../src/scenario.js';
import { FakeLeverClient } from './fake-client.js';
import { scenarioInput } from './fixtures.js';

const scenario = parseCheckoutScenario(scenarioInput({ users: 400 }));
const alternate = (user: { id: string }): string =>
  Number(user.id.split('_')[2]) % 2 === 0 ? 'one-page' : 'multi-step';

describe('runSdkDriver', () => {
  it('002/AC-9.1: variant comes from getVariant, never from the generator', async () => {
    const client = new FakeLeverClient(alternate);
    await runSdkDriver(scenario, client, { flushEveryUsers: 50 });

    const variants = client.calls.filter((call) => call.kind === 'getVariant');
    expect(variants).toHaveLength(400);
    expect(new Set(variants.map((call) => call.name))).toEqual(new Set(['checkout-layout']));
    // Every layout after the exposure is the one getVariant returned for that user.
    const exposed = new Set<string>();
    let checked = 0;
    for (const call of client.calls) {
      if (call.kind === 'getVariant') exposed.add(call.userId);
      else if (exposed.has(call.userId) && call.properties?.layout !== undefined) {
        expect(call.properties.layout).toBe(alternate({ id: call.userId }));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(client.closed).toBe(true);
  });

  it('002/AC-9.1: users without a variant send no business events', async () => {
    const client = new FakeLeverClient(() => null);
    const result = await runSdkDriver(scenario, client);
    expect(client.calls.filter((call) => call.kind === 'getVariant')).toHaveLength(400);
    // Only pre-period history, tracked before getVariant, may exist: never a funnel step.
    const funnel = client.calls.filter((call) => call.kind === 'track' && call.name !== 'purchase');
    expect(funnel).toHaveLength(0);
    for (const call of client.calls.filter((c) => c.kind === 'track')) {
      const ownVariantCall = client.calls.findIndex(
        (c) => c.kind === 'getVariant' && c.userId === call.userId,
      );
      expect(client.calls.indexOf(call)).toBeLessThan(ownVariantCall);
    }
    expect(result.unassignedUsers).toBe(400);
    expect(result.usersByVariant).toEqual({});
  });

  it('tracks history before the exposure so it lands in the pre-period', async () => {
    const client = new FakeLeverClient(alternate);
    await runSdkDriver(scenario, client);
    const firstVariant = new Map<string, number>();
    client.calls.forEach((call, index) => {
      if (call.kind === 'getVariant') firstVariant.set(call.userId, index);
    });
    const history = client.calls.filter(
      (call, index) => call.kind === 'track' && index < (firstVariant.get(call.userId) ?? Infinity),
    );
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((call) => call.name === 'purchase')).toBe(true);
  });

  it('run fails when the sdk drops events', async () => {
    const client = new FakeLeverClient(alternate);
    client.dropOnFlush = 3;
    await expect(runSdkDriver(scenario, client, { flushEveryUsers: 100 })).rejects.toThrow(
      TrafficRunError,
    );
    expect(client.closed).toBe(true);
  });

  it('fails when events are left unsent at the end', async () => {
    const client = new FakeLeverClient(alternate);
    client.close = () => {
      client.closed = true;
      return Promise.resolve();
    };
    client.flush = () => Promise.resolve();
    await expect(runSdkDriver(scenario, client)).rejects.toThrow(/unsent/);
  });

  it('paces users when a rate is configured', async () => {
    const paced = parseCheckoutScenario(scenarioInput({ users: 30, rate: { usersPerSecond: 10 } }));
    const sleeps: number[] = [];
    let clock = 0;
    await runSdkDriver(paced, new FakeLeverClient(alternate), {
      flushEveryUsers: 10,
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(3000);
  });

  it('report contains the injected effect and per-variant counts', async () => {
    const client = new FakeLeverClient(alternate);
    const result = await runSdkDriver(scenario, client);
    const report = buildReport(scenario, result, client.getMetrics().events);

    expect(trafficReportSchema.parse(report)).toEqual(report);
    expect(report.users).toEqual({
      total: 400,
      byVariant: { 'one-page': 200, 'multi-step': 200 },
      unassigned: 0,
    });
    expect(report.injected['one-page']).toEqual({ conversionRate: 0.1, meanRevenueCents: 18_000 });
    expect(report.injected['multi-step']?.conversionRate).toBeCloseTo(0.11);
    expect(report.injected['multi-step']?.meanRevenueCents).toBe(18_000);
    const tracked = client.calls.filter((call) => call.kind === 'track').length;
    expect(Object.values(report.events.tracked).reduce((a, b) => a + b, 0)).toBe(tracked);
    expect(report.events.tracked.page_view).toBe(400);
    expect(report.sdk?.dropped).toBe(0);
    expect(report.sdk?.enqueued).toBe(tracked + 400);
    expect(JSON.stringify(report)).not.toMatch(/syn_/);
  });
});
