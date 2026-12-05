import { recoEventPropertiesSchema, type RecoEventProperties } from '@lever/schemas';

import type { Showcase, ShowcaseItem } from './showcase';

// Showcase events (003/AC-6.3, FR-008, store-003 D5): one `reco_impression` per product shown,
// and one `reco_click` per click, both with the five fields of section 10.

export type ShownShowcase = Extract<Showcase, { kind: 'shown' }>;

export function recoProperties(showcase: ShownShowcase, item: ShowcaseItem): RecoEventProperties {
  return {
    recommendationId: showcase.recommendationId,
    productId: item.product.id,
    position: item.position,
    slot: showcase.slot,
    modelVersion: showcase.modelVersion,
  };
}

/** One impression per displayed item, never for the items the showcase dropped. */
export function impressionProperties(showcase: ShownShowcase): RecoEventProperties[] {
  return showcase.items.map((item) => recoProperties(showcase, item));
}

/** Link of a showcase card: the click route tracks `reco_click`, then redirects. */
export function clickHref(showcase: ShownShowcase, item: ShowcaseItem): string {
  const query = new URLSearchParams({
    p: item.product.id,
    pos: String(item.position),
    s: showcase.slot,
    m: showcase.modelVersion,
  });
  return `/r/${encodeURIComponent(showcase.recommendationId)}?${query.toString()}`;
}

/** Click properties from the route's path and query; undefined when anything is invalid. */
export function parseClick(
  recommendationId: string,
  query: URLSearchParams,
): RecoEventProperties | undefined {
  const parsed = recoEventPropertiesSchema.safeParse({
    recommendationId,
    productId: query.get('p'),
    position: Number(query.get('pos') ?? Number.NaN),
    slot: query.get('s'),
    modelVersion: query.get('m'),
  });
  return parsed.success ? parsed.data : undefined;
}
