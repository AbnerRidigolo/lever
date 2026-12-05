import type { RecoSlot } from '@lever/schemas';
import type { Logger } from 'pino';

import type { Catalog } from '@/catalog/catalog';
import type { Product } from '@/catalog/schema';

import type { RecommendationClient, RecommendationFailure } from './client';

// Orchestration of the showcase (store-003 D4): call the service, keep the last popularity list
// of each slot, and never block the page. The store does not reorder the items it receives
// (ranking is the author's); it only drops products missing from its catalog.

export const SHOWCASE_LIMIT = 8;
/** How long the last `cold_start` (popularity) list of a slot can stand in for the service. */
export const POPULARITY_CACHE_MS = 300_000;

export type ShowcaseOmitReason = RecommendationFailure | 'disabled' | 'empty';
export type RequestOutcome = 'ok' | RecommendationFailure;

export interface ShowcaseItem {
  product: Product;
  position: number;
}

export type Showcase =
  | {
      kind: 'shown';
      source: 'service' | 'cache';
      slot: RecoSlot;
      recommendationId: string;
      modelVersion: string;
      items: ShowcaseItem[];
    }
  | { kind: 'omitted'; slot: RecoSlot; reason: ShowcaseOmitReason };

export interface ShowcaseMetrics {
  recommendationRequest(slot: RecoSlot, outcome: RequestOutcome, seconds: number): void;
  showcaseOmitted(slot: RecoSlot, reason: ShowcaseOmitReason): void;
}

export interface ShowcaseRequest {
  userId: string;
  slot: RecoSlot;
  modelVersion?: string;
  contextProductId?: string;
}

interface CachedList {
  recommendationId: string;
  modelVersion: string;
  productIds: { productId: string; position: number }[];
  expiresAt: number;
}

export type ShowcaseLoader = (request: ShowcaseRequest) => Promise<Showcase>;

export function createShowcaseLoader(deps: {
  /** Undefined when the service is not configured: the showcase is omitted. */
  client: RecommendationClient | undefined;
  catalog: () => Promise<Catalog>;
  logger: Logger;
  metrics?: ShowcaseMetrics;
  cacheTtlMs?: number;
  now?: () => number;
}): ShowcaseLoader {
  const now = deps.now ?? Date.now;
  const ttl = deps.cacheTtlMs ?? POPULARITY_CACHE_MS;
  const popularity = new Map<RecoSlot, CachedList>();

  function omit(slot: RecoSlot, reason: ShowcaseOmitReason): Showcase {
    // No user id in the log (AGENTS.md).
    deps.logger.warn({ slot, reason }, 'recommendations showcase omitted');
    deps.metrics?.showcaseOmitted(slot, reason);
    return { kind: 'omitted', slot, reason };
  }

  function toItems(
    catalog: Catalog,
    slot: RecoSlot,
    entries: { productId: string; position: number }[],
  ): ShowcaseItem[] {
    const items: ShowcaseItem[] = [];
    for (const entry of entries) {
      const product = catalog.findById(entry.productId);
      if (product === undefined) {
        deps.logger.warn(
          { slot, productId: entry.productId },
          'recommended product not in the catalog, skipped',
        );
        continue;
      }
      items.push({ product, position: entry.position });
    }
    return items;
  }

  return async (request) => {
    const { slot } = request;
    if (deps.client === undefined) return omit(slot, 'disabled');

    const started = now();
    const outcome = await deps.client({
      userId: request.userId,
      slot,
      limit: SHOWCASE_LIMIT,
      ...(request.modelVersion === undefined ? {} : { modelVersion: request.modelVersion }),
      ...(request.contextProductId === undefined
        ? {}
        : { contextProductId: request.contextProductId }),
    });
    deps.metrics?.recommendationRequest(slot, outcome.kind, Math.max(0, now() - started) / 1000);

    let catalog: Catalog;
    try {
      catalog = await deps.catalog();
    } catch {
      return omit(slot, 'error');
    }

    if (outcome.kind === 'ok') {
      const { response } = outcome;
      const entries = response.items.map(({ productId, position }) => ({ productId, position }));
      if (response.fallback === 'cold_start') {
        popularity.set(slot, {
          recommendationId: response.recommendationId,
          modelVersion: response.modelVersion,
          productIds: entries,
          expiresAt: now() + ttl,
        });
      }
      const items = toItems(catalog, slot, entries);
      if (items.length === 0) return omit(slot, 'empty');
      return {
        kind: 'shown',
        source: 'service',
        slot,
        recommendationId: response.recommendationId,
        modelVersion: response.modelVersion,
        items,
      };
    }

    deps.logger.warn(
      { slot, reason: outcome.kind, status: outcome.status },
      'recommendation request failed',
    );
    const cached = popularity.get(slot);
    if (cached !== undefined && cached.expiresAt > now()) {
      const items = toItems(catalog, slot, cached.productIds);
      if (items.length > 0) {
        deps.logger.info({ slot, reason: outcome.kind }, 'showing the cached popularity list');
        return {
          kind: 'shown',
          source: 'cache',
          slot,
          recommendationId: cached.recommendationId,
          modelVersion: cached.modelVersion,
          items,
        };
      }
    }
    return omit(slot, outcome.kind);
  };
}
