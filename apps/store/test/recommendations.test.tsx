import { recoEventPropertiesSchema, type EventProperties } from '@lever/schemas';
import { NextRequest } from 'next/server';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clickHref, impressionProperties, parseClick } from '@/reco/events';
import { createShowcaseLoader, type Showcase } from '@/reco/showcase';

import { testCatalog } from './catalog-fixture';
import { captureLogger } from './helpers';

const RECO_ID = '2b7f0e4c-8d1a-4c3e-9f6b-5a0d1c2e3f40';

const mocks = vi.hoisted(() => ({
  tracked: [] as { name: string; properties: EventProperties }[],
  showcase: null as Showcase | null,
}));

vi.mock('@/lever/events', () => ({
  trackEvent: (name: string, properties: EventProperties) => {
    mocks.tracked.push({ name, properties });
  },
}));
vi.mock('@/reco/store-showcase', () => ({
  loadShowcase: () => Promise.resolve(mocks.showcase),
}));
vi.mock('@/catalog/store-catalog', async () => {
  const { testCatalog: catalog } = await import('./catalog-fixture');
  return { getCatalog: () => Promise.resolve(catalog) };
});
vi.mock('@/server/logger', async () => {
  const { pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});

const { Recommendations } = await import('@/components/recommendations');
const { GET } = await import('@/app/r/[recommendationId]/route');

function product(id: string) {
  const found = testCatalog.findById(id);
  if (found === undefined) throw new Error(`missing ${id}`);
  return found;
}

const shown: Extract<Showcase, { kind: 'shown' }> = {
  kind: 'shown',
  source: 'service',
  slot: 'home',
  recommendationId: RECO_ID,
  modelVersion: 'tt-v2',
  items: [
    { product: product('prd-0002'), position: 1 },
    { product: product('prd-0019'), position: 2 },
  ],
};

/** Every `href` in a rendered element tree, rendering function components along the way. */
function hrefs(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(hrefs);
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<{ href?: string; children?: ReactNode }>;
  if (typeof element.type === 'function') {
    return hrefs((element.type as (props: unknown) => ReactNode)(element.props));
  }
  const own = typeof element.props.href === 'string' ? [element.props.href] : [];
  return [...own, ...hrefs(element.props.children)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (!isValidElement(node)) return '';
  return textOf((node.props as { children?: ReactNode }).children);
}

beforeEach(() => {
  mocks.tracked.length = 0;
  mocks.showcase = null;
});

describe('recommendations showcase and reco events', () => {
  it('003/AC-6.3: each displayed product sends one reco_impression with the five fields', async () => {
    mocks.showcase = shown;
    const element = await Recommendations({ slot: 'home' });
    expect(textOf(element)).toContain('Recomendados para você');
    expect(mocks.tracked.map((t) => t.name)).toEqual(['reco_impression', 'reco_impression']);
    expect(mocks.tracked.map((t) => recoEventPropertiesSchema.parse(t.properties))).toEqual([
      {
        recommendationId: RECO_ID,
        productId: 'prd-0002',
        position: 1,
        slot: 'home',
        modelVersion: 'tt-v2',
      },
      {
        recommendationId: RECO_ID,
        productId: 'prd-0019',
        position: 2,
        slot: 'home',
        modelVersion: 'tt-v2',
      },
    ]);
    expect(hrefs(element)).toEqual(shown.items.map((item) => clickHref(shown, item)));
  });

  it('003/AC-6.6: an omitted showcase renders nothing and tracks nothing', async () => {
    mocks.showcase = { kind: 'omitted', slot: 'home', reason: 'timeout' } satisfies Showcase;
    expect(await Recommendations({ slot: 'home' })).toBeNull();
    expect(mocks.tracked).toEqual([]);
  });

  it('003/AC-6.3: a click sends reco_click and redirects to the product', async () => {
    const [first] = shown.items;
    if (first === undefined) throw new Error('no item');
    const href = clickHref(shown, first);
    const response = await GET(new NextRequest(`http://localhost:3002${href}`), {
      params: Promise.resolve({ recommendationId: RECO_ID }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      `http://localhost:3002/products/${first.product.slug}`,
    );
    expect(mocks.tracked).toEqual([
      {
        name: 'reco_click',
        properties: {
          recommendationId: RECO_ID,
          productId: 'prd-0002',
          position: 1,
          slot: 'home',
          modelVersion: 'tt-v2',
        },
      },
    ]);
  });

  it('003/AC-6.3: an invalid click or an unknown product is not tracked', async () => {
    for (const query of [
      'p=prd-0002&pos=0&s=home&m=tt',
      'p=prd-0002&pos=1&s=cart&m=tt',
      'p=prd-9999&pos=1&s=home&m=tt',
    ]) {
      const response = await GET(new NextRequest(`http://localhost:3002/r/${RECO_ID}?${query}`), {
        params: Promise.resolve({ recommendationId: RECO_ID }),
      });
      expect(response.headers.get('location')).toBe('http://localhost:3002/');
    }
    expect(parseClick('not-a-uuid', new URLSearchParams('p=prd-0002&pos=1&s=home&m=tt'))).toBe(
      undefined,
    );
    expect(mocks.tracked).toEqual([]);
  });

  it('003/AC-6.3: products missing from the catalog are skipped and not tracked', async () => {
    const { logger, lines } = captureLogger();
    const load = createShowcaseLoader({
      client: () =>
        Promise.resolve({
          kind: 'ok',
          response: {
            recommendationId: RECO_ID,
            modelVersion: 'tt-v1',
            fallback: null,
            items: [
              { productId: 'prd-0001', score: 0.9, position: 1 },
              { productId: 'prd-9999', score: 0.8, position: 2 },
              { productId: 'prd-0019', score: 0.7, position: 3 },
            ],
          },
        }),
      catalog: () => Promise.resolve(testCatalog),
      logger,
    });
    const showcase = await load({
      userId: 'user-1',
      slot: 'product_page',
      contextProductId: 'prd-0002',
    });
    if (showcase.kind !== 'shown') throw new Error('expected a showcase');
    expect(impressionProperties(showcase).map((p) => [p.productId, p.position])).toEqual([
      ['prd-0001', 1],
      ['prd-0019', 3],
    ]);
    expect(lines).toContainEqual(expect.objectContaining({ productId: 'prd-9999' }));

    mocks.showcase = showcase;
    await Recommendations({ slot: 'product_page', contextProductId: 'prd-0002' });
    expect(mocks.tracked.map((t) => t.properties.productId)).toEqual(['prd-0001', 'prd-0019']);
  });
});
