import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runRecoDriver, RECO_PHASES } from '../src/drivers/reco.js';
import { TrafficRunError } from '../src/drivers/sdk.js';
import { loadTrafficEnv } from '../src/env.js';
import { createTrafficMetrics } from '../src/metrics.js';
import { createRecommendationClient } from '../src/recommendation-client.js';
import { trafficReportSchema } from '../src/report.js';
import { parseCliArgs, runTraffic, type RunDeps } from '../src/run.js';
import { FakeLeverClient } from './fake-client.js';
import {
  fakeCatalog,
  fakeResponse,
  recoScenario,
  startFakeRecommendationService,
  type FakeRecommendationService,
} from './reco-fixtures.js';

const catalog = fakeCatalog();
const logger = pino({ level: 'silent' });
const alternate = (user: { id: string }): string | null => {
  const n = Number(user.id.split('_')[2]);
  if (n % 10 === 9) return null;
  return n % 2 === 0 ? 'v1' : 'v2';
};
const base = recoScenario();
const scenario = recoScenario({
  users: 60,
  recommendation: {
    ...base.recommendation,
    slots: ['home', 'product_page'],
    rates: { sessionRate: 1, baseCtr: 0.8, basePurchase: 0.5 },
    variantModels: { v1: 'two-tower-v1', v2: 'two-tower-v2' },
  },
});

let service: FakeRecommendationService;
let fallbackEvery = 0;
let counter = 0;

beforeAll(async () => {
  service = await startFakeRecommendationService((body) => {
    counter += 1;
    // The list depends on the user and slot only, never on the model version: any difference
    // between variants in behaviour would have to come from the generator (AC-7.3).
    const fallback = fallbackEvery > 0 && counter % fallbackEvery === 0 ? 'error' : null;
    const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    return { status: 200, body: fakeResponse(catalog, body, fallback, id) };
  });
});
afterAll(async () => {
  await service.close();
});

const recoClient = (): ReturnType<typeof createRecommendationClient> =>
  createRecommendationClient({ baseUrl: service.url, apiKey: 'lvr_dev_test' });

describe('runRecoDriver', () => {
  it('003/AC-7.3: the driver sends the variant modelVersion to the service and passes only the list to the user', async () => {
    service.requests.length = 0;
    const client = new FakeLeverClient(alternate);
    const result = await runRecoDriver(scenario, 'experiment', client, {
      catalog,
      recommendations: recoClient(),
      flushEveryUsers: 7,
    });
    const assigned = 60 - 6;
    expect(result.unassignedUsers).toBe(6);
    expect(service.requests).toHaveLength(assigned * 2);
    for (const { body } of service.requests) {
      const variant = alternate({ id: body.userId });
      expect(body.modelVersion).toBe(variant === 'v1' ? 'two-tower-v1' : 'two-tower-v2');
      if (body.slot === 'product_page') expect(body.contextProductId).toMatch(/^prd-/);
    }
    // Reco events carry the modelVersion the service answered, never a variant key.
    const reco = client.calls.filter((c) => c.name === 'reco_impression');
    expect(reco.length).toBe(assigned * 2 * 8);
    for (const call of reco) {
      expect(['two-tower-v1', 'two-tower-v2']).toContain(call.properties?.modelVersion);
      expect(Object.values(call.properties ?? {})).not.toContain('v1');
    }
    expect(result.tally.responsesByFallback.none).toBe(assigned * 2);
    expect(result.tracked.reco_click).toBeGreaterThan(0);
    expect(client.closed).toBe(true);
  });

  it('003/AC-7.3: with identical lists, v1 and v2 users behave identically', async () => {
    const single = recoScenario({ users: 1 });
    const runAs = async (variant: string): Promise<unknown[]> => {
      const client = new FakeLeverClient(() => variant);
      await runRecoDriver(single, 'experiment', client, {
        catalog,
        recommendations: {
          recommend: (request) =>
            Promise.resolve(
              fakeResponse(
                catalog,
                { ...request, limit: request.limit ?? 8 },
                null,
                '00000000-0000-4000-8000-000000000001',
              ),
            ),
        },
      });
      return client.calls
        .filter((c) => c.kind === 'track')
        .map((c) => ({ ...c, properties: { ...c.properties, modelVersion: undefined } }));
    };
    expect(await runAs('v2')).toEqual(await runAs('v1'));
  });

  it('003/AC-7.2: two runs with the same seed and service responses emit the same events', async () => {
    const run = async (): Promise<unknown[]> => {
      counter = 0;
      const client = new FakeLeverClient(alternate);
      await runRecoDriver(scenario, 'history', client, { catalog });
      await runRecoDriver(scenario, 'experiment', client, {
        catalog,
        recommendations: recoClient(),
      });
      return client.calls;
    };
    const first = await run();
    expect(await run()).toEqual(first);
  });

  it('the history phase never calls getVariant or the service', async () => {
    service.requests.length = 0;
    const client = new FakeLeverClient(alternate);
    const result = await runRecoDriver(scenario, 'history', client, { catalog });
    expect(client.calls.filter((c) => c.kind === 'getVariant')).toHaveLength(0);
    expect(service.requests).toHaveLength(0);
    expect(result.tally.sessions).toBe(0);
    expect(result.tracked.product_view).toBe(60 * scenario.recommendation.historySessions);
  });

  it('fails without a recommendation client in the experiment phase and on event loss', async () => {
    await expect(
      runRecoDriver(scenario, 'experiment', new FakeLeverClient(alternate), { catalog }),
    ).rejects.toThrow(/recommendation client/);
    const lossy = new FakeLeverClient(alternate);
    lossy.dropOnFlush = 1;
    await expect(
      runRecoDriver(scenario, 'history', lossy, { catalog, flushEveryUsers: 5 }),
    ).rejects.toThrow(TrafficRunError);
    expect(lossy.closed).toBe(true);
  });

  it('paces users with usersPerSecond', async () => {
    const paced = recoScenario({ users: 4, rate: { usersPerSecond: 2, concurrency: 1 } });
    const waits: number[] = [];
    await runRecoDriver(paced, 'history', new FakeLeverClient(alternate), {
      catalog,
      flushEveryUsers: 2,
      now: () => 0,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits).toEqual([1000, 2000]);
  });
});

describe('runTraffic with reco-model', () => {
  const env = loadTrafficEnv({
    LEVER_API_KEY: 'lvr_dev_test',
    DATABASE_URL: 'postgres://u:p@localhost:5432/lever',
  });
  const deps = (client: FakeLeverClient): RunDeps => ({
    env: { ...env, LEVER_RECOMMENDATION_URL: service.url },
    logger,
    metrics: createTrafficMetrics(),
    createClient: () => Object.assign(client, { ready: () => Promise.resolve('ready') }),
    loadCatalog: () => Promise.resolve(catalog),
  });

  it('003/AC-7.2: the history phase runs before the experiment phase and the report records the cutoff', async () => {
    fallbackEvery = 5;
    const client = new FakeLeverClient(alternate);
    const history = await runTraffic(scenario, 'sdk', deps(client), 'history');
    const historyCalls = client.calls.length;
    const experiment = await runTraffic(scenario, 'sdk', deps(client), 'experiment');
    fallbackEvery = 0;

    expect(trafficReportSchema.parse(history)).toEqual(history);
    expect(history.reco?.phase).toBe('history');
    expect(experiment.reco?.phase).toBe('experiment');
    const cutoff = history.reco?.cutoff ?? '';
    expect(Date.parse(cutoff)).toBeLessThanOrEqual(Date.parse(experiment.reco?.startedAt ?? ''));
    expect(experiment.reco?.cutoff).toBe(experiment.reco?.startedAt);
    // Every history event was tracked before the first exposure of the experiment.
    expect(client.calls.findIndex((c) => c.kind === 'getVariant')).toBe(historyCalls);
    expect(history.events.tracked.reco_impression).toBeUndefined();
    expect(experiment.reco?.responsesByFallback.error).toBeGreaterThan(0);
    expect(experiment.reco?.meanAffinityByPosition).toHaveLength(8);
    expect(experiment.reco?.expectedCtr).toBeGreaterThan(0);
    expect(experiment.users.byVariant).toEqual({ v1: 30, v2: 24 });
    expect(experiment.injected).toEqual({});
  });

  it('requires --phase, DATABASE_URL and the sdk mode for the reco-model history', async () => {
    const client = new FakeLeverClient(alternate);
    await expect(runTraffic(scenario, 'sdk', deps(client))).rejects.toThrow(/--phase/);
    await expect(runTraffic(scenario, 'store', deps(client), 'history')).rejects.toThrow(
      /history phase runs in sdk mode/,
    );
    await expect(
      runTraffic(
        scenario,
        'sdk',
        {
          env: { ...env, DATABASE_URL: undefined },
          logger,
          metrics: createTrafficMetrics(),
        },
        'history',
      ),
    ).rejects.toThrow(/DATABASE_URL/);
  });

  it('003/AC-6.5: the reco-model store mode needs LEVER_STORE_URL', async () => {
    await expect(
      runTraffic(scenario, 'store', deps(new FakeLeverClient(alternate)), 'experiment'),
    ).rejects.toThrow(/LEVER_STORE_URL/);
  });

  it('parses --phase', () => {
    expect(parseCliArgs(['--scenario', 'r.json', '--phase', 'history']).phase).toBe('history');
    expect(() => parseCliArgs(['--scenario', 'r.json', '--phase', 'later'])).toThrow(/--phase/);
    expect(RECO_PHASES).toEqual(['history', 'experiment']);
  });
});
