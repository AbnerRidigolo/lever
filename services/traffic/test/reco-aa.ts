import { readFileSync } from 'node:fs';

import type { UserContext } from '@lever/schemas';

import { runRecoDriver } from '../src/drivers/reco.js';
import { createRecommendationClient } from '../src/recommendation-client.js';
import { parseScenario, type RecoScenario } from '../src/scenario.js';
import { FakeLeverClient } from './fake-client.js';
import { fakeCatalog, fakeResponse, startFakeRecommendationService } from './reco-fixtures.js';

// Shared by the reco A/A tests (spec 003, 8.5; plan-quality D7): the CI one only counts, the
// author one (test/author) analyses the same run with packages/stats.

const SCENARIO_URL = new URL('../scenarios/reco-aa.json', import.meta.url);

/** scenarios/reco-aa.json, with `users` and `seed` optionally overridden for a faster run. */
export function recoAaScenario(overrides: { users?: number } = {}): RecoScenario {
  const raw = JSON.parse(readFileSync(SCENARIO_URL, 'utf8')) as Record<string, unknown>;
  const scenario = parseScenario({ ...raw, ...overrides });
  if (scenario.experimentKey !== 'reco-model') throw new Error('reco-aa is not reco-model');
  return scenario;
}

/** Deterministic 50/50 split by the user number; the stand-in for the author's assignment. */
export const halfSplit = (user: Pick<UserContext, 'id'>): string => {
  const n = Number(user.id.split('_').at(-1));
  return n % 2 === 0 ? 'v1' : 'v2';
};

export interface UserOutcome {
  variant: string;
  impressions: number;
  clicks: number;
  /** The product ids of every list the user was shown, in order. */
  lists: string[][];
}

export interface RecoAaRun {
  users: Map<string, UserOutcome>;
  /** Model versions the generator asked for, by variant. */
  requestedModels: Record<string, string[]>;
}

/**
 * The experiment phase of reco-aa against a fake service that answers from the user and slot only
 * (the same list for both variants, whatever model version is asked).
 */
export async function runRecoAa(
  scenario: RecoScenario,
  assign: (user: Pick<UserContext, 'id'>) => string | null = halfSplit,
): Promise<RecoAaRun> {
  const catalog = fakeCatalog();
  let counter = 0;
  const service = await startFakeRecommendationService((body) => {
    counter += 1;
    const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    return { status: 200, body: fakeResponse(catalog, body, null, id) };
  });
  const client = new FakeLeverClient(assign);
  try {
    await runRecoDriver(scenario, 'experiment', client, {
      catalog,
      recommendations: createRecommendationClient({ baseUrl: service.url, apiKey: 'lvr_dev_aa' }),
    });
  } finally {
    await service.close();
  }

  const users = new Map<string, UserOutcome>();
  const requestedModels: Record<string, string[]> = {};
  for (const call of client.calls) {
    if (call.kind === 'getVariant') {
      const variant = assign({ id: call.userId }) ?? 'none';
      users.set(call.userId, { variant, impressions: 0, clicks: 0, lists: [] });
      continue;
    }
    const outcome = users.get(call.userId);
    if (outcome === undefined) continue;
    if (call.name === 'reco_impression') {
      outcome.impressions += 1;
      const position = Number(call.properties?.position);
      if (position === 1) outcome.lists.push([]);
      outcome.lists.at(-1)?.push(String(call.properties?.productId));
      const model = String(call.properties?.modelVersion);
      const models = (requestedModels[outcome.variant] ??= []);
      if (!models.includes(model)) models.push(model);
    } else if (call.name === 'reco_click') {
      outcome.clicks += 1;
    }
  }
  return { users, requestedModels };
}

/** Impressions and clicks summed by variant. */
export function countsByVariant(
  run: RecoAaRun,
): Record<string, { impressions: number; clicks: number }> {
  const counts: Record<string, { impressions: number; clicks: number }> = {};
  for (const outcome of run.users.values()) {
    const entry = (counts[outcome.variant] ??= { impressions: 0, clicks: 0 });
    entry.impressions += outcome.impressions;
    entry.clicks += outcome.clicks;
  }
  return counts;
}
