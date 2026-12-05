import type { LeverClient, LeverEventMetrics } from '@lever/sdk';

import { createRng, deriveSeed } from '../random.js';
import type { CheckoutScenario } from '../scenario.js';
import {
  createSyntheticUser,
  simulateFunnel,
  simulateHistory,
  type StepName,
} from '../user-model.js';

/** What the driver needs from `LeverClient`; the real client satisfies it. */
export type DriverClient = Pick<LeverClient, 'getVariant' | 'track' | 'flush' | 'close'> & {
  getMetrics(): { events: LeverEventMetrics | null };
};

export interface SdkDriverOptions {
  /** Users simulated between two `flush()` calls (backpressure, D6). */
  flushEveryUsers?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called once per user with the variant `getVariant` returned. */
  onUser?: (variantKey: string | null) => void;
  /** Called after each `track`. */
  onEvent?: (name: StepName) => void;
}

export interface DriverResult {
  usersByVariant: Record<string, number>;
  unassignedUsers: number;
  tracked: Partial<Record<StepName, number>>;
}

/** The run lost events or could not deliver them; never ignored (a silent loss is a false SRM). */
export class TrafficRunError extends Error {
  override readonly name = 'TrafficRunError';
}

export const DEFAULT_FLUSH_EVERY_USERS = 1000;

export const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function assertNoLoss(events: LeverEventMetrics | null, final: boolean): void {
  if (events === null) throw new TrafficRunError('the sdk client has no events option');
  if (events.dropped > 0 || events.rejected > 0) {
    throw new TrafficRunError(
      `the sdk lost events: dropped=${String(events.dropped)} rejected=${String(events.rejected)}`,
    );
  }
  if (final && events.queueSize > 0) {
    throw new TrafficRunError(`${String(events.queueSize)} events left unsent`);
  }
}

/**
 * Sends every user of the scenario through the SDK (plan-traffic, T3): pre-period history first,
 * then `getVariant` (which assigns and queues the exposure), then the funnel for that variant.
 * Users without a variant send nothing after `getVariant`. Closes the client in every case.
 */
export async function runSdkDriver(
  scenario: CheckoutScenario,
  client: DriverClient,
  options: SdkDriverOptions = {},
): Promise<DriverResult> {
  const flushEvery = options.flushEveryUsers ?? DEFAULT_FLUSH_EVERY_USERS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  const result: DriverResult = { usersByVariant: {}, unassignedUsers: 0, tracked: {} };
  const started = now();

  const track = (
    name: StepName,
    user: ReturnType<typeof createSyntheticUser>,
    properties: Parameters<DriverClient['track']>[2],
  ): void => {
    client.track(name, user, properties);
    result.tracked[name] = (result.tracked[name] ?? 0) + 1;
    options.onEvent?.(name);
  };

  try {
    for (let index = 0; index < scenario.users; index++) {
      const user = createSyntheticUser(scenario, index);
      const rng = createRng(deriveSeed(scenario.seed, index));
      const history = simulateHistory(scenario, rng);
      for (const step of history.steps) track(step.name, user, step.properties);

      const variantKey = client.getVariant(scenario.experimentKey, user);
      options.onUser?.(variantKey);
      if (variantKey === null) {
        result.unassignedUsers += 1;
      } else {
        result.usersByVariant[variantKey] = (result.usersByVariant[variantKey] ?? 0) + 1;
        for (const step of simulateFunnel(scenario, rng, variantKey, history)) {
          track(step.name, user, step.properties);
        }
      }

      if ((index + 1) % flushEvery === 0) {
        await client.flush();
        assertNoLoss(client.getMetrics().events, false);
        const usersPerSecond = scenario.rate.usersPerSecond;
        if (usersPerSecond !== undefined) {
          const due = started + ((index + 1) / usersPerSecond) * 1000;
          const wait = due - now();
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
