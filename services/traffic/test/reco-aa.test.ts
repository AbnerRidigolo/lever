import { describe, expect, it } from 'vitest';

import { countsByVariant, halfSplit, recoAaScenario, runRecoAa } from './reco-aa.js';

// Reco A/A (spec 003, 8.5; plan-quality D7 i): both variants ask for the same model, the fake
// service answers the same list to both, and the generator's click rates per variant stay close.
// Only counts: the significance test is the author's (test/author/reco-aa.author.test.ts).

const scenario = recoAaScenario({ users: 1200 });

describe('reco A/A scenario', () => {
  it('003/8.5: scenarios/reco-aa.json maps both variants to the same model version', () => {
    const full = recoAaScenario();
    const models = full.recommendation.variantModels ?? {};
    expect(Object.keys(models).sort()).toEqual(['v1', 'v2']);
    expect(models.v1).toBe(models.v2);
  });

  it('003/8.5: reco A/A sends the same list to both variants and click rates match within the seeded bound', async () => {
    const run = await runRecoAa(scenario);
    const model = scenario.recommendation.variantModels?.v1;
    expect(run.requestedModels).toEqual({ v1: [model], v2: [model] });

    // Swapping the variants changes nothing a user sees or does: the variant is not an input.
    const swapped = await runRecoAa(scenario, (user) => (halfSplit(user) === 'v1' ? 'v2' : 'v1'));
    for (const [userId, outcome] of run.users) {
      const other = swapped.users.get(userId);
      expect(other?.lists, userId).toEqual(outcome.lists);
      expect(other?.clicks, userId).toBe(outcome.clicks);
    }

    const counts = countsByVariant(run);
    const v1 = counts.v1 ?? { impressions: 0, clicks: 0 };
    const v2 = counts.v2 ?? { impressions: 0, clicks: 0 };
    expect(v1.impressions).toBeGreaterThan(1000);
    expect(v2.impressions).toBeGreaterThan(1000);
    // Fixed seed, fixed counts: the bound is a sanity range for this seed, not a test of
    // significance (that is the author's statistics).
    const ctr1 = v1.clicks / v1.impressions;
    const ctr2 = v2.clicks / v2.impressions;
    expect(Math.abs(ctr1 - ctr2)).toBeLessThan(0.01);
  });
});
