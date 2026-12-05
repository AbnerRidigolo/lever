import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  PRODUCT_CATEGORIES,
  recommendationRequestSchema,
  recommendationResponseSchema,
  type Product,
  type RecommendationRequest,
  type RecommendationResponse,
} from '@lever/schemas';

import type { Catalog } from '../src/catalog.js';
import { parseScenario, type RecoScenario } from '../src/scenario.js';
import { recoScenarioInput } from './fixtures.js';

export function recoScenario(overrides: Record<string, unknown> = {}): RecoScenario {
  const scenario = parseScenario(recoScenarioInput(overrides));
  if (scenario.experimentKey !== 'reco-model') throw new Error('fixture is not reco-model');
  return scenario;
}

/** A synthetic in-memory catalog of `size` products (no database). */
export function fakeCatalog(size = 200): Catalog {
  const products: Product[] = Array.from({ length: size }, (_, i) => ({
    productId: `prd-${String(i + 1).padStart(4, '0')}`,
    name: `Produto ${String(i + 1)}`,
    description: 'Produto sintético de teste',
    category: PRODUCT_CATEGORIES[i % 4] ?? 'casa',
    priceCents: 1_000 + ((i * 7919) % 49_000),
    active: true,
    display: { hue: i % 360, shape: 'circle' },
  }));
  let minCents = Infinity;
  let maxCents = 0;
  for (const p of products) {
    minCents = Math.min(minCents, p.priceCents);
    maxCents = Math.max(maxCents, p.priceCents);
  }
  return {
    products,
    byId: new Map(products.map((p) => [p.productId, p])),
    priceRange: { minCents, maxCents },
  };
}

/** A deterministic response for a request: products picked from the user id and slot. */
export function fakeResponse(
  catalog: Catalog,
  request: RecommendationRequest,
  fallback: RecommendationResponse['fallback'] = null,
  recommendationId: string = randomUUID(),
): RecommendationResponse {
  let hash = 0;
  for (const char of `${request.userId}:${request.slot}`)
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const items = Array.from({ length: request.limit }, (_, i) => {
    const product = catalog.products[(hash + i * 37) % catalog.products.length];
    if (product === undefined) throw new Error('empty catalog');
    return { productId: product.productId, score: 1 - i / 100, position: i + 1 };
  });
  return recommendationResponseSchema.parse({
    recommendationId,
    modelVersion: request.modelVersion ?? 'production-v1',
    fallback,
    items,
  });
}

export interface FakeRecommendationService {
  url: string;
  requests: { body: RecommendationRequest; authorization: string | undefined }[];
  close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Local stand-in for `POST /v1/recommendations` (the service belongs to another worktree);
 * `respond` returns the status and body, validated by the caller's schema.
 */
export async function startFakeRecommendationService(
  respond: (body: RecommendationRequest) => { status: number; body: unknown },
): Promise<FakeRecommendationService> {
  const requests: FakeRecommendationService['requests'] = [];
  const server: Server = createServer((request, response) => {
    readBody(request)
      .then((raw) => {
        const body = recommendationRequestSchema.parse(raw);
        requests.push({ body, authorization: request.headers.authorization });
        const answer = respond(body);
        response
          .writeHead(answer.status, { 'content-type': 'application/json' })
          .end(JSON.stringify(answer.body));
      })
      .catch((error: unknown) => {
        response.writeHead(400).end(JSON.stringify({ error: String(error) }));
      });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
