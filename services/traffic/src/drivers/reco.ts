import type { RecoSlot } from '@lever/schemas';

import type { Catalog } from '../catalog.js';
import { drawPreference, pickByAffinity } from '../preference.js';
import { bernoulli, createRng, deriveSeed, type Rng } from '../random.js';
import type { RecommendationClient } from '../recommendation-client.js';
import {
  createRecoTally,
  recordSession,
  simulateRecoHistory,
  simulateRecoSession,
  type RecoContext,
  type RecoStep,
  type RecoTally,
} from '../reco-model.js';
import type { RecoScenario } from '../scenario.js';
import { createSyntheticUser } from '../user-model.js';
import {
  assertNoLoss,
  DEFAULT_FLUSH_EVERY_USERS,
  realSleep,
  TrafficRunError,
  type DriverClient,
} from './sdk.js';

/** The two runs of the reco-model scenario, in this order (003, plan-traffic D4). */
export const RECO_PHASES = ['history', 'experiment'] as const;
export type RecoPhase = (typeof RECO_PHASES)[number];

/** Stream salt per phase, so the behaviour draws of one phase do not shift the other's. */
const PHASE_STREAM: Record<RecoPhase, number> = { history: 1, experiment: 2 };

export interface RecoDriverOptions {
  catalog: Catalog;
  /** Required in the experiment phase; the history phase never calls the service. */
  recommendations?: RecommendationClient;
  flushEveryUsers?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onUser?: (variantKey: string | null) => void;
  onResponse?: (fallback: string) => void;
}

export interface RecoDriverResult {
  usersByVariant: Record<string, number>;
  unassignedUsers: number;
  tracked: Record<string, number>;
  tally: RecoTally;
}

/**
 * Runs one phase of the reco-model scenario through the SDK (plan-traffic T5). Each user has the
 * same latent preference in both phases (its own seeded stream). History: browsing and purchases,
 * no exposure. Experiment: `getVariant` → the variant's `modelVersion` (D6) → the service → the
 * simulated user, who receives only the returned list (AC-7.3). Closes the client in every case.
 */
export async function runRecoDriver(
  scenario: RecoScenario,
  phase: RecoPhase,
  client: DriverClient,
  options: RecoDriverOptions,
): Promise<RecoDriverResult> {
  const reco = scenario.recommendation;
  const context: RecoContext = { catalog: options.catalog, reco };
  const flushEvery = options.flushEveryUsers ?? DEFAULT_FLUSH_EVERY_USERS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  const result: RecoDriverResult = {
    usersByVariant: {},
    unassignedUsers: 0,
    tracked: {},
    tally: createRecoTally(reco.limit),
  };
  const started = now();

  try {
    for (let index = 0; index < scenario.users; index++) {
      const user = createSyntheticUser(scenario, index);
      const userSeed = deriveSeed(scenario.seed, index);
      const preference = drawPreference(
        createRng(userSeed),
        reco.preference,
        options.catalog.priceRange,
      );
      const rng = createRng(deriveSeed(userSeed, PHASE_STREAM[phase]));
      const track = (steps: readonly RecoStep[]): void => {
        for (const step of steps) {
          client.track(step.name, user, step.properties);
          result.tracked[step.name] = (result.tracked[step.name] ?? 0) + 1;
        }
      };

      if (phase === 'history') {
        track(simulateRecoHistory(preference, context, rng));
      } else {
        const service = options.recommendations;
        if (service === undefined) {
          throw new TrafficRunError('the experiment phase needs a recommendation client');
        }
        const variantKey = client.getVariant(scenario.experimentKey, user);
        options.onUser?.(variantKey);
        if (variantKey === null) {
          result.unassignedUsers += 1;
        } else {
          result.usersByVariant[variantKey] = (result.usersByVariant[variantKey] ?? 0) + 1;
          const modelVersion = reco.variantModels?.[variantKey];
          for (const slot of reco.slots) {
            if (!bernoulli(rng, reco.rates.sessionRate)) continue;
            const contextProductId = contextProduct(slot, rng, context, preference, track);
            const response = await service.recommend({
              userId: user.id,
              slot,
              limit: reco.limit,
              ...(modelVersion === undefined ? {} : { modelVersion }),
              ...(contextProductId === undefined ? {} : { contextProductId }),
            });
            options.onResponse?.(response.fallback ?? 'none');
            const list = { ...response, slot };
            const session = simulateRecoSession(list, preference, context, rng);
            recordSession(result.tally, list, session);
            track(session.steps);
          }
        }
      }

      if ((index + 1) % flushEvery === 0) {
        await client.flush();
        assertNoLoss(client.getMetrics().events, false);
        const usersPerSecond = scenario.rate.usersPerSecond;
        if (usersPerSecond !== undefined) {
          const wait = started + ((index + 1) / usersPerSecond) * 1000 - now();
          if (wait > 0) await sleep(wait);
        }
      }
    }
    await client.flush();
  } finally {
    await client.close();
  }
  assertNoLoss(client.getMetrics().events, true);
  return result;
}

/** On a product page, the user first views a product picked by affinity; it is the context. */
function contextProduct(
  slot: RecoSlot,
  rng: Rng,
  context: RecoContext,
  preference: ReturnType<typeof drawPreference>,
  track: (steps: readonly RecoStep[]) => void,
): string | undefined {
  if (slot !== 'product_page') return undefined;
  const product = pickByAffinity(
    rng,
    context.catalog.products,
    preference,
    context.reco.preference,
  );
  track([{ name: 'product_view', properties: { productId: product.productId } }]);
  return product.productId;
}
