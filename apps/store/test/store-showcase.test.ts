import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createStubAdapter } from '@/lever/stub-adapter';

import { USER } from './helpers';
import { json, startFakeRecoService } from './reco-fake-service';

const RECO_ID = '2b7f0e4c-8d1a-4c3e-9f6b-5a0d1c2e3f40';
const service = startFakeRecoService();

const mocks = vi.hoisted(() => ({ identityFails: false }));

vi.mock('@/lever', () => ({
  getLever: () =>
    Promise.resolve(
      createStubAdapter({
        overrides: { flags: {}, experiments: { 'reco-model': 'v2' } },
        onExposure: () => undefined,
      }),
    ),
}));
vi.mock('@/server/context', () => ({
  getIdentity: () =>
    mocks.identityFails
      ? Promise.reject(new Error('no request scope'))
      : Promise.resolve({ user: USER }),
}));
vi.mock('@/server/db', () => ({
  storeDb: () => {
    throw new Error('DATABASE_URL is required (catalog and orders)');
  },
}));
vi.mock('@/catalog/store-catalog', async () => {
  const { testCatalog } = await import('./catalog-fixture');
  return { getCatalog: () => Promise.resolve(testCatalog) };
});
vi.mock('@/server/logger', async () => {
  const { pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});

const { loadShowcase } = await import('@/reco/store-showcase');

describe('showcase of the current request', () => {
  beforeAll(() => {
    process.env.LEVER_ADAPTER = 'stub';
    process.env.LEVER_RECOMMENDATION_URL = service.url();
    // Generous: this test is about the wiring, not the runner's speed.
    process.env.RECOMMENDATION_TIMEOUT_MS = '10000';
  });

  it('003/AC-6.2: reads the variant, falls back to no modelVersion when the lookup fails, and shows the list', async () => {
    service.handle((_request, res) => {
      json(res, 200, {
        recommendationId: RECO_ID,
        modelVersion: 'tt-prod',
        fallback: null,
        items: [{ productId: 'prd-0001', score: 1, position: 1 }],
      });
    });
    const showcase = await loadShowcase('product_page', 'prd-0002');
    expect(service.requests[0]?.body).toEqual({
      userId: USER.id,
      slot: 'product_page',
      limit: 8,
      contextProductId: 'prd-0002',
    });
    expect(showcase).toMatchObject({ kind: 'shown', modelVersion: 'tt-prod' });
  });

  it('003/AC-6.6: an unexpected failure omits the showcase instead of throwing', async () => {
    mocks.identityFails = true;
    try {
      await expect(loadShowcase('home')).resolves.toEqual({
        kind: 'omitted',
        slot: 'home',
        reason: 'error',
      });
    } finally {
      mocks.identityFails = false;
    }
  });
});
