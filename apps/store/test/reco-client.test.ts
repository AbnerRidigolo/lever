import { describe, expect, it } from 'vitest';

import { createRecommendationClient } from '@/reco/client';
import { createShowcaseLoader, type ShowcaseMetrics } from '@/reco/showcase';

import { testCatalog } from './catalog-fixture';
import { captureLogger } from './helpers';
import { json, startFakeRecoService } from './reco-fake-service';

const service = startFakeRecoService();
const KEY = 'lvr_dev_fictitious-key-for-tests';
// Generous budget for the answering cases: they must not depend on the runner's speed.
const GENEROUS_MS = 10_000;
// The slow service never answers, so this short budget always expires, however fast the runner.
const SHORT_MS = 200;

const RECO_ID = '2b7f0e4c-8d1a-4c3e-9f6b-5a0d1c2e3f40';

function response(fallback: 'cold_start' | 'error' | null, ids = ['prd-0002', 'prd-0001']) {
  return {
    recommendationId: RECO_ID,
    modelVersion: fallback === null ? 'tt-v2' : 'popularity',
    fallback,
    items: ids.map((productId, index) => ({
      productId,
      score: 1 - index / 10,
      position: index + 1,
    })),
  };
}

function client(timeoutMs = GENEROUS_MS) {
  return createRecommendationClient({ baseUrl: service.url(), apiKey: KEY, timeoutMs });
}

function recordingMetrics() {
  const calls: string[] = [];
  const metrics: ShowcaseMetrics = {
    recommendationRequest: (slot, outcome) => calls.push(`request:${slot}:${outcome}`),
    showcaseOmitted: (slot, reason) => calls.push(`omitted:${slot}:${reason}`),
  };
  return { calls, metrics };
}

describe('recommendation client and showcase', () => {
  it('003/AC-6.2: the request carries the API key, slot, limit and contextProductId', async () => {
    service.handle((_request, res) => {
      json(res, 200, response(null));
    });
    const outcome = await client()({
      userId: 'user-1',
      slot: 'product_page',
      limit: 8,
      modelVersion: 'tt-v2',
      contextProductId: 'prd-0001',
    });
    expect(outcome.kind).toBe('ok');
    expect(service.requests).toHaveLength(1);
    expect(service.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(service.requests[0]?.body).toEqual({
      userId: 'user-1',
      slot: 'product_page',
      limit: 8,
      modelVersion: 'tt-v2',
      contextProductId: 'prd-0001',
    });

    const { logger } = captureLogger();
    const load = createShowcaseLoader({
      client: client(),
      catalog: () => Promise.resolve(testCatalog),
      logger,
    });
    const showcase = await load({ userId: 'user-1', slot: 'home' });
    expect(service.requests.at(-1)?.body).toEqual({ userId: 'user-1', slot: 'home', limit: 8 });
    expect(showcase).toMatchObject({
      kind: 'shown',
      source: 'service',
      recommendationId: RECO_ID,
      modelVersion: 'tt-v2',
    });
    if (showcase.kind !== 'shown') throw new Error('expected a showcase');
    // The order and positions are the service's; the store never reorders (author's ranking).
    expect(showcase.items.map((i) => [i.product.id, i.position])).toEqual([
      ['prd-0002', 1],
      ['prd-0001', 2],
    ]);
  });

  it('003/AC-6.6: a slow service yields the cached popularity list or no showcase, with the reason logged', async () => {
    const { logger, lines } = captureLogger();
    const { calls, metrics } = recordingMetrics();
    let clock = 0;
    const loader = (timeoutMs: number) =>
      createShowcaseLoader({
        client: client(timeoutMs),
        catalog: () => Promise.resolve(testCatalog),
        logger,
        metrics,
        now: () => clock,
      });

    // No cached list yet: the slow service leaves the page without a showcase.
    service.handle(() => undefined);
    const fresh = loader(SHORT_MS);
    expect(await fresh({ userId: 'user-1', slot: 'home' })).toEqual({
      kind: 'omitted',
      slot: 'home',
      reason: 'timeout',
    });
    expect(lines).toContainEqual(expect.objectContaining({ slot: 'home', reason: 'timeout' }));
    expect(calls).toEqual(['request:home:timeout', 'omitted:home:timeout']);
    expect(JSON.stringify(lines)).not.toContain('user-1');

    // A popularity (cold_start) answer is kept and stands in when the service is slow.
    const load = loader(SHORT_MS);
    service.handle((_request, res) => {
      json(res, 200, response('cold_start'));
    });
    expect(await load({ userId: 'user-1', slot: 'home' })).toMatchObject({ source: 'service' });
    service.handle(() => undefined);
    const cached = await load({ userId: 'user-2', slot: 'home' });
    expect(cached).toMatchObject({
      kind: 'shown',
      source: 'cache',
      recommendationId: RECO_ID,
      modelVersion: 'popularity',
    });
    // Per slot: the product page has no cached list.
    expect(await load({ userId: 'user-2', slot: 'product_page' })).toMatchObject({
      kind: 'omitted',
      reason: 'timeout',
    });
    // After the TTL (5 min) the cached list is gone.
    clock = 300_001;
    expect(await load({ userId: 'user-2', slot: 'home' })).toMatchObject({ kind: 'omitted' });
  });

  it('003/AC-6.6: 5xx, 404 and an invalid body never throw', async () => {
    const cases: [string, (res: Parameters<Parameters<typeof service.handle>[0]>[1]) => void][] = [
      [
        'error',
        (res) => {
          json(res, 503, { error: { code: 'unavailable', message: 'down' } });
        },
      ],
      [
        'not_found',
        (res) => {
          json(res, 404, { error: { code: 'not_found', message: 'no model' } });
        },
      ],
      [
        'invalid_response',
        (res) => {
          json(res, 200, { items: 'nope' });
        },
      ],
      ['invalid_response', (res) => res.writeHead(200).end('not json')],
      ['error', (res) => res.destroy()],
    ];
    const { logger, lines } = captureLogger();
    for (const [reason, answer] of cases) {
      service.handle((_request, res) => {
        answer(res);
      });
      const load = createShowcaseLoader({
        client: client(),
        catalog: () => Promise.resolve(testCatalog),
        logger,
      });
      await expect(load({ userId: 'user-1', slot: 'home' })).resolves.toEqual({
        kind: 'omitted',
        slot: 'home',
        reason,
      });
    }
    // A refused connection is an error too.
    const down = createRecommendationClient({
      baseUrl: 'http://127.0.0.1:9',
      apiKey: KEY,
      timeoutMs: GENEROUS_MS,
    });
    expect((await down({ userId: 'u', slot: 'home', limit: 8 })).kind).toBe('error');
    expect(lines.filter((l) => l.msg === 'recommendations showcase omitted')).toHaveLength(5);
  });

  it('003/AC-6.6: without a configured service the showcase is omitted without a request', async () => {
    const { logger } = captureLogger();
    const { calls, metrics } = recordingMetrics();
    service.handle((_request, res) => {
      json(res, 200, response(null));
    });
    const load = createShowcaseLoader({
      client: undefined,
      catalog: () => Promise.resolve(testCatalog),
      logger,
      metrics,
    });
    expect(await load({ userId: 'u', slot: 'home' })).toMatchObject({ reason: 'disabled' });
    expect(service.requests).toHaveLength(0);
    expect(calls).toEqual(['omitted:home:disabled']);
  });
});
