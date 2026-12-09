import type { RatioStats } from '@lever/schemas';
import { ratioDeltaTest } from '@lever/stats';
import { describe, expect, it } from 'vitest';

import { recoAaScenario, runRecoAa, type RecoAaRun } from '../reco-aa.js';

// Reco A/A analysed by the author's statistics (spec 003, 8.5; plan-quality D7 ii). Runs with
// `test:author`; it fails until packages/stats is written. Same run as test/reco-aa.test.ts.

function ratioStats(run: RecoAaRun, variant: string): RatioStats {
  const stats: RatioStats = {
    kind: 'ratio',
    n: 0,
    sumNum: 0,
    sumNum2: 0,
    sumDen: 0,
    sumDen2: 0,
    sumNumDen: 0,
  };
  for (const outcome of run.users.values()) {
    if (outcome.variant !== variant || outcome.impressions === 0) continue;
    stats.n += 1;
    stats.sumNum += outcome.clicks;
    stats.sumNum2 += outcome.clicks ** 2;
    stats.sumDen += outcome.impressions;
    stats.sumDen2 += outcome.impressions ** 2;
    stats.sumNumDen += outcome.clicks * outcome.impressions;
  }
  return stats;
}

describe('reco A/A with the author statistics', () => {
  it('003/8.5: reco A/A shows no significant CTR difference (author stats)', async () => {
    const run = await runRecoAa(recoAaScenario({ users: 1200 }));
    const result = ratioDeltaTest(ratioStats(run, 'v1'), ratioStats(run, 'v2'));
    expect(result.pValue).toBeGreaterThan(0.05);
    expect(result.ciLow).toBeLessThan(0);
    expect(result.ciHigh).toBeGreaterThan(0);
  });
});
