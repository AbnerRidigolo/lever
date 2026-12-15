import type { RecoSlot } from '@lever/schemas';

import type { Catalog } from '../catalog.js';
import { drawPreference, pickByAffinity } from '../preference.js';
import { bernoulli, createRng, deriveSeed } from '../random.js';
import {
  createRecoTally,
  recordSession,
  simulateRecoSession,
  type RecoContext,
  type RecoList,
  type RecoTally,
} from '../reco-model.js';
import type { RecoScenario } from '../scenario.js';
import { Browser, decodeEntities, findForm, type FetchLike, type Page } from './http.js';
import { TrafficRunError } from './sdk.js';
import { placeOrder } from './store.js';

// Store mode of the reco-model scenario (003/AC-6.5, plan-quality D3). The store asks the SDK for
// the variant, calls the service and emits `reco_impression` and `reco_click` itself; the
// generator only reads the rendered showcase, decides clicks with the same preference model as
// the sdk mode and follows the store's click link. The model version printed in the links is
// read for the report only, never for a decision (AC-7.3).

/** Stream salt of the experiment phase, the same as in the sdk mode (drivers/reco.ts). */
const EXPERIMENT_STREAM = 2;

/** `<a href="/r/..." data-testid="reco-card">`, as apps/store renders a showcase card. */
const CARD = /<a\b[^>]*?\bhref="(\/r\/[^"]+)"[^>]*?\bdata-testid="reco-card"/g;

export interface ShowcaseCard {
  productId: string;
  position: number;
  /** The click link, decoded; following it makes the store track `reco_click`. */
  href: string;
}

export interface ParsedShowcase {
  recommendationId: string;
  modelVersion: string;
  items: ShowcaseCard[];
}

/** The showcase of `slot` in a rendered page, in display order, or null when it was left out. */
export function parseShowcase(html: string, slot: RecoSlot): ParsedShowcase | null {
  let showcase: ParsedShowcase | null = null;
  for (const [, raw = ''] of html.matchAll(CARD)) {
    const href = decodeEntities(raw);
    const url = new URL(href, 'http://store.invalid');
    if (url.searchParams.get('s') !== slot) continue;
    const recommendationId = decodeURIComponent(url.pathname.slice('/r/'.length));
    const productId = url.searchParams.get('p') ?? '';
    const position = Number(url.searchParams.get('pos'));
    const modelVersion = url.searchParams.get('m') ?? '';
    showcase ??= { recommendationId, modelVersion, items: [] };
    // One showcase per slot: a card of another recommendation is not part of it.
    if (recommendationId !== showcase.recommendationId) continue;
    if (showcase.items.some((item) => item.productId === productId)) continue;
    showcase.items.push({ productId, position, href });
  }
  showcase?.items.sort((a, b) => a.position - b.position);
  return showcase;
}

/** The store's product slug (apps/store/src/catalog/slug.ts): name plus the productId number. */
export function productSlug(name: string, productId: string): string {
  const number = productId.replace(/^prd-/, '');
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return base === '' ? number : `${base}-${number}`;
}

export interface RecoStoreDriverOptions {
  catalog: Catalog;
  fetch?: FetchLike;
  onUser?: (variantKey: string | null) => void;
}

export interface RecoStoreDriverResult {
  usersByVariant: Record<string, number>;
  unassignedUsers: number;
  tracked: Record<string, number>;
  tally: RecoTally;
  /** Slot visits whose page came without the showcase (AC-6.6). */
  showcasesOmitted: number;
  ordersPlaced: number;
}

/** Runs the experiment phase of reco-model against the store's pages (no SDK in the generator). */
export async function runRecoStoreDriver(
  scenario: RecoScenario,
  storeUrl: string,
  options: RecoStoreDriverOptions,
): Promise<RecoStoreDriverResult> {
  const reco = scenario.recommendation;
  const context: RecoContext = { catalog: options.catalog, reco };
  const variantOf = new Map(
    Object.entries(reco.variantModels ?? {}).map(([variant, model]) => [model, variant]),
  );
  const result: RecoStoreDriverResult = {
    usersByVariant: {},
    unassignedUsers: 0,
    tracked: {},
    tally: createRecoTally(reco.limit),
    showcasesOmitted: 0,
    ordersPlaced: 0,
  };
  const count = (name: string): void => {
    result.tracked[name] = (result.tracked[name] ?? 0) + 1;
  };

  const visit = async (index: number): Promise<void> => {
    const userSeed = deriveSeed(scenario.seed, index);
    const preference = drawPreference(
      createRng(userSeed),
      reco.preference,
      options.catalog.priceRange,
    );
    const rng = createRng(deriveSeed(userSeed, EXPERIMENT_STREAM));
    const browser = new Browser(storeUrl, options.fetch);
    let shownModel: string | null = null;
    try {
      for (const slot of reco.slots) {
        if (!bernoulli(rng, reco.rates.sessionRate)) continue;
        let path = '/';
        if (slot === 'product_page') {
          const product = pickByAffinity(
            rng,
            options.catalog.products,
            preference,
            reco.preference,
          );
          const name = options.catalog.byId.get(product.productId)?.name ?? '';
          path = `/products/${productSlug(name, product.productId)}`;
          count('product_view');
        }
        const page = await browser.get(path);
        const showcase = parseShowcase(page.html, slot);
        if (showcase === null) {
          result.showcasesOmitted += 1;
          continue;
        }
        shownModel ??= showcase.modelVersion;
        const list: RecoList = {
          recommendationId: showcase.recommendationId,
          modelVersion: showcase.modelVersion,
          fallback: null,
          items: showcase.items.map(({ productId, position }) => ({
            productId,
            position,
            score: 0,
          })),
          slot,
        };
        const session = simulateRecoSession(list, preference, context, rng);
        recordSession(result.tally, list, session);
        let current: Page | null = null;
        let currentPath = '';
        for (const step of session.steps) {
          count(step.name);
          if (step.name === 'reco_click') {
            const card = showcase.items.find(
              (item) => item.productId === step.properties.productId,
            );
            if (card === undefined) throw new TrafficRunError('clicked card not in the showcase');
            current = await browser.get(card.href);
            currentPath = new URL(current.url).pathname;
            if (!currentPath.startsWith('/products/')) {
              throw new TrafficRunError(
                `the click link of ${card.productId} led to ${currentPath}`,
              );
            }
          } else if (step.name === 'add_to_cart' && current !== null) {
            await browser.submit(currentPath, findForm(current.html, ['productId']), {});
          } else if (step.name === 'purchase') {
            if (!(await placeOrder(browser, rng))) {
              throw new TrafficRunError('the store did not confirm the order');
            }
            result.ordersPlaced += 1;
          }
        }
      }
    } finally {
      const variant = shownModel === null ? undefined : variantOf.get(shownModel);
      options.onUser?.(variant ?? null);
      if (variant === undefined) result.unassignedUsers += 1;
      else result.usersByVariant[variant] = (result.usersByVariant[variant] ?? 0) + 1;
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < scenario.users) {
      const index = next;
      next += 1;
      await visit(index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(scenario.rate.concurrency, scenario.users) }, worker),
  );
  return result;
}
