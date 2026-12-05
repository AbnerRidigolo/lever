import { randomUUID } from 'node:crypto';

import { apiErrorSchema, type RecommendationRequest } from '@lever/schemas';
import type { AuthenticatedKey } from '@lever/service-kit';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import type { Recommender } from '../src/routes/recommendations.js';
import {
  bearer,
  createApiKey,
  createDbApiKeys,
  seededEnvironment,
  silentLogger,
  useTestDb,
} from './helpers.js';

const db = useTestDb();
let app: FastifyInstance;
let key: string;
let environmentId: string;
const calls: { auth: AuthenticatedKey; request: RecommendationRequest }[] = [];

/** Fixed popularity answer: the route is tested apart from the flow. */
const recommend: Recommender = (auth, request) => {
  calls.push({ auth, request });
  return Promise.resolve({
    recommendationId: randomUUID(),
    modelVersion: 'popularity',
    fallback: 'cold_start',
    items: [{ productId: 'prd-0001', score: 1, position: 1 }],
  });
};

beforeAll(async () => {
  ({ environmentId } = await seededEnvironment(db, 'development'));
  ({ key } = await createApiKey(db, environmentId, 'development'));
  app = buildApp({ logger: silentLogger, apiKeys: createDbApiKeys(db), recommend });
  await app.ready();
});

afterAll(() => app.close());

const post = (payload: unknown, headers: Record<string, string> = bearer(key)) =>
  app.inject({
    method: 'POST',
    url: '/v1/recommendations',
    headers,
    payload: payload as object,
  });

describe('POST /v1/recommendations', () => {
  it('003/AC-5.5: an invalid API key answers 401 in the errors.ts format', async () => {
    for (const headers of [
      {},
      { authorization: 'Bearer nope' },
      bearer('lvr_dev_' + 'a'.repeat(43)),
    ]) {
      const response = await post({ userId: 'u-1', slot: 'home' }, headers);
      expect(response.statusCode).toBe(401);
      expect(apiErrorSchema.parse(response.json()).error.code).toBe('unauthorized');
    }
  });

  it('003/AC-5.5: the environment comes from the API key', async () => {
    calls.length = 0;
    const response = await post({ userId: 'u-1', slot: 'home' });
    expect(response.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.auth.environmentId).toBe(environmentId);
    // The default limit of section 8.3 is applied before the flow.
    expect(calls[0]?.request).toEqual({ userId: 'u-1', slot: 'home', limit: 8 });
  });

  it('003/AC-5.1: an invalid body answers 400 (limit outside 1..20, unknown slot)', async () => {
    for (const body of [
      { userId: 'u-1', slot: 'home', limit: 0 },
      { userId: 'u-1', slot: 'home', limit: 21 },
      { userId: 'u-1', slot: 'cart' },
      { slot: 'home' },
      { userId: 'u-1', slot: 'home', contextProductId: 'p-1' },
    ]) {
      const response = await post(body);
      expect(response.statusCode).toBe(400);
      const error = apiErrorSchema.parse(response.json()).error;
      expect(error.code).toBe('bad_request');
      expect(error.details?.length).toBeGreaterThan(0);
    }
  });

  it('003/AC-5.1: the response is the one of the flow, validated', async () => {
    const response = await post({ userId: 'u-1', slot: 'product_page', limit: 3 });
    expect(response.json()).toMatchObject({
      modelVersion: 'popularity',
      fallback: 'cold_start',
      items: [{ productId: 'prd-0001', score: 1, position: 1 }],
    });
  });
});

describe('health and metrics', () => {
  it('/healthz and /metrics respond', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });

    const metrics = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain('lever_reco_http_requests_total');
    expect(metrics.body).toContain('lever_reco_stage_duration_seconds');
  });
});
