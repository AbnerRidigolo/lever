import { RECO_EVENT_NAMES, recoEventPropertiesSchema } from '@lever/schemas';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';

import { TrafficRunError } from '../src/drivers/sdk.js';
import { drawPreference, type LatentPreference } from '../src/preference.js';
import { createRng, type Rng } from '../src/random.js';
import { createRecommendationClient } from '../src/recommendation-client.js';
import {
  createRecoTally,
  recordSession,
  simulateRecoHistory,
  simulateRecoSession,
  type RecoContext,
  type RecoList,
} from '../src/reco-model.js';
import {
  fakeCatalog,
  fakeResponse,
  recoScenario,
  startFakeRecommendationService,
  type FakeRecommendationService,
} from './reco-fixtures.js';

const catalog = fakeCatalog();
const scenario = recoScenario({
  recommendation: {
    ...recoScenario().recommendation,
    rates: { sessionRate: 1, baseCtr: 0.9, basePurchase: 0.8 },
  },
});
const context: RecoContext = { catalog, reco: scenario.recommendation };
const preferenceOf = (seed: number): LatentPreference =>
  drawPreference(createRng(seed), scenario.recommendation.preference, catalog.priceRange);

function list(userId: string): RecoList {
  return {
    slot: 'home',
    ...fakeResponse(catalog, { userId, slot: 'home', limit: 8, modelVersion: 'v-any' }),
  };
}

describe('simulateRecoSession', () => {
  it('003/AC-7.3: the same list yields the same clicks and purchases for v1 and v2', () => {
    // The variant never reaches the simulator: the driver asked with different model versions,
    // but the service returned the same list, so behaviour is identical.
    let clicks = 0;
    for (let u = 0; u < 30; u++) {
      const shown = list(`syn_7_${String(u)}`);
      const asV1 = simulateRecoSession(shown, preferenceOf(u), context, createRng(u));
      const asV2 = simulateRecoSession(shown, preferenceOf(u), context, createRng(u));
      expect(asV2).toEqual(asV1);
      clicks += asV1.steps.filter((step) => step.name === 'reco_click').length;
    }
    expect(clicks).toBeGreaterThan(0);
  });

  it('003/AC-7.3: simulateRecoSession has no variant parameter', () => {
    expectTypeOf<Parameters<typeof simulateRecoSession>>().toEqualTypeOf<
      [RecoList, LatentPreference, RecoContext, Rng]
    >();
    expect(simulateRecoSession.length).toBe(4);
  });

  it('reco events pass recoEventPropertiesSchema with recommendationId, productId, position, slot and modelVersion', () => {
    const shown = list('syn_7_2');
    const { steps } = simulateRecoSession(shown, preferenceOf(2), context, createRng(1));
    const impressions = steps.filter((s) => s.name === 'reco_impression');
    expect(impressions).toHaveLength(shown.items.length);
    for (const step of steps.filter((s) =>
      (RECO_EVENT_NAMES as readonly string[]).includes(s.name),
    )) {
      const properties = recoEventPropertiesSchema.parse(step.properties);
      expect(properties.recommendationId).toBe(shown.recommendationId);
      expect(properties.modelVersion).toBe(shown.modelVersion);
      expect(properties.slot).toBe('home');
    }
    // Every click is followed by the product view of the same product.
    steps.forEach((step, i) => {
      if (step.name === 'reco_click') {
        expect(steps[i + 1]).toEqual({
          name: 'product_view',
          properties: { productId: step.properties.productId },
        });
      }
    });
  });

  it('a product outside the catalog stops the run with TrafficRunError', () => {
    const shown = list('syn_7_3');
    const bad = { ...shown, items: [{ productId: 'prd-9999', score: 1, position: 1 }] };
    expect(() => simulateRecoSession(bad, preferenceOf(3), context, createRng(1))).toThrow(
      TrafficRunError,
    );
  });
});

describe('simulateRecoHistory', () => {
  it('003/AC-7.2: the history phase emits only browsing and purchase events, no reco events', () => {
    const names = new Set<string>();
    for (let u = 0; u < 50; u++) {
      for (const step of simulateRecoHistory(preferenceOf(u), context, createRng(u))) {
        names.add(step.name);
      }
    }
    expect([...names].sort()).toEqual(
      ['add_to_cart', 'checkout_start', 'page_view', 'product_view', 'purchase'].sort(),
    );
  });

  it('003/AC-7.2: history purchases carry the catalog price and the same seed repeats them', () => {
    const a = simulateRecoHistory(preferenceOf(9), context, createRng(9));
    expect(simulateRecoHistory(preferenceOf(9), context, createRng(9))).toEqual(a);
    const views = a.filter((s) => s.name === 'product_view');
    expect(views).toHaveLength(scenario.recommendation.historySessions);
    for (const step of a.filter((s) => s.name === 'purchase')) {
      expect(step.properties.revenueCents).toBeGreaterThan(0);
      expect(step.properties.orderId).toMatch(/^LV-/);
    }
  });
});

describe('recommendation client and tally', () => {
  let service: FakeRecommendationService;
  let mode: 'ok' | 'fallback' | 'invalid' | 'error' = 'ok';

  beforeAll(async () => {
    service = await startFakeRecommendationService((body) => {
      if (mode === 'invalid') return { status: 200, body: { items: 'nope' } };
      if (mode === 'error') return { status: 500, body: { error: { code: 'internal' } } };
      return {
        status: 200,
        body: fakeResponse(catalog, body, mode === 'fallback' ? 'cold_start' : null),
      };
    });
  });
  afterAll(async () => {
    await service.close();
  });

  const client = (): ReturnType<typeof createRecommendationClient> =>
    createRecommendationClient({ baseUrl: service.url, apiKey: 'lvr_dev_test' });

  it('sends a validated request with the api key and returns the parsed response', async () => {
    mode = 'ok';
    const response = await client().recommend({
      userId: 'syn_7_1',
      slot: 'home',
      limit: 4,
      modelVersion: 'two-tower-v2',
    });
    expect(response.items).toHaveLength(4);
    expect(response.modelVersion).toBe('two-tower-v2');
    expect(service.requests.at(-1)).toEqual({
      body: { userId: 'syn_7_1', slot: 'home', limit: 4, modelVersion: 'two-tower-v2' },
      authorization: 'Bearer lvr_dev_test',
    });
  });

  it('a fallback response is shown like any list and counted in the report', async () => {
    mode = 'fallback';
    const response = await client().recommend({ userId: 'syn_7_2', slot: 'home', limit: 8 });
    expect(response.fallback).toBe('cold_start');
    const shown: RecoList = { slot: 'home', ...response };
    const session = simulateRecoSession(shown, preferenceOf(4), context, createRng(2));
    expect(session.steps.filter((s) => s.name === 'reco_impression')).toHaveLength(8);
    const tally = createRecoTally(8);
    recordSession(tally, shown, session);
    recordSession(tally, { ...shown, fallback: null }, session);
    expect(tally.responsesByFallback).toEqual({ none: 1, cold_start: 1, error: 0 });
    expect(tally.impressions).toBe(16);
    expect(tally.affinitySumByPosition).toHaveLength(8);
    expect(tally.expectedClicks).toBeGreaterThan(0);
  });

  it('an invalid service response stops the run with TrafficRunError', async () => {
    mode = 'invalid';
    await expect(client().recommend({ userId: 'u', slot: 'home', limit: 8 })).rejects.toThrow(
      /invalid recommendation response/,
    );
    mode = 'error';
    await expect(client().recommend({ userId: 'u', slot: 'home', limit: 8 })).rejects.toThrow(
      TrafficRunError,
    );
    const down = createRecommendationClient({ baseUrl: 'http://127.0.0.1:9', apiKey: 'k' });
    await expect(down.recommend({ userId: 'u', slot: 'home', limit: 8 })).rejects.toThrow(
      /recommendation request failed/,
    );
    await expect(client().recommend({ userId: '', slot: 'home', limit: 8 })).rejects.toThrow(
      /invalid recommendation request/,
    );
  });
});
