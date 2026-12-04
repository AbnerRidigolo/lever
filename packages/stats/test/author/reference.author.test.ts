import { describe, expect, it } from 'vitest';

import {
  compareVariants,
  cupedAdjust,
  cupedTheta,
  holmAdjust,
  proportionsZTest,
  ratioDeltaTest,
  sampleSizePerVariant,
  srmTest,
  welchTTest,
} from '../../src/index.js';
import {
  conversionStats,
  cupedStats,
  expectClose,
  meanStats,
  ratioStats,
  reference,
  sampleSizeInput,
  srmInput,
} from './load-reference.js';

const { conversion, welch, ratio, cuped, cupedNoHistory, cupedConversion } = reference;

describe('002 reference values: effect tests', () => {
  it('002/AC-6.1: conversion z test matches the reference effect, interval and p-value', () => {
    const result = proportionsZTest(
      conversionStats(conversion.control),
      conversionStats(conversion.treatment),
    );
    expect(result.method).toBe('z_test_proportions');
    expect(result.cuped).toBe(false);
    expect(result.theta).toBeNull();
    expect(result.df).toBeNull();
    expectClose(result.valueControl, conversion.valueControl);
    expectClose(result.valueTreatment, conversion.valueTreatment);
    expectClose(result.deltaAbs, conversion.deltaAbs);
    expectClose(result.ciLow, conversion.ciLow);
    expectClose(result.ciHigh, conversion.ciHigh);
    expectClose(result.statistic, conversion.z);
    expectClose(result.pValue, conversion.pValue);
  });

  it('002/AC-6.1: welch t test matches the reference effect, degrees of freedom, interval and p-value', () => {
    const result = welchTTest(meanStats(welch.control), meanStats(welch.treatment));
    expect(result.method).toBe('welch_t_test');
    expect(result.cuped).toBe(false);
    expectClose(result.valueControl, welch.meanControl);
    expectClose(result.valueTreatment, welch.meanTreatment);
    expectClose(result.deltaAbs, welch.deltaAbs);
    expectClose(result.df ?? Number.NaN, welch.df);
    expectClose(result.statistic, welch.t);
    expectClose(result.pValue, welch.pValue);
    expectClose(result.ciLow, welch.ciLow);
    expectClose(result.ciHigh, welch.ciHigh);
  });

  it('002/AC-6.1 / Q7: ratio delta method matches the reference effect, interval and p-value', () => {
    const result = ratioDeltaTest(ratioStats(ratio.control), ratioStats(ratio.treatment));
    expect(result.method).toBe('delta_method');
    expect(result.cuped).toBe(false);
    expectClose(result.valueControl, ratio.ratioControl);
    expectClose(result.valueTreatment, ratio.ratioTreatment);
    expectClose(result.deltaAbs, ratio.deltaAbs);
    expectClose(result.statistic, ratio.z);
    expectClose(result.pValue, ratio.pValue);
    expectClose(result.ciLow, ratio.ciLow);
    expectClose(result.ciHigh, ratio.ciHigh);
  });

  it('002/AC-6.1: relative effect interval matches the delta-method reference', () => {
    const z = proportionsZTest(
      conversionStats(conversion.control),
      conversionStats(conversion.treatment),
    );
    expectClose(z.deltaRel, conversion.deltaRel);
    expectClose(z.ciRelLow, conversion.ciRelLow);
    expectClose(z.ciRelHigh, conversion.ciRelHigh);

    // Interpretation D6.3 (to confirm): the Welch relative interval uses the normal quantile.
    const w = welchTTest(meanStats(welch.control), meanStats(welch.treatment));
    expectClose(w.deltaRel, welch.deltaRel);
    expectClose(w.ciRelLow, welch.ciRelLow);
    expectClose(w.ciRelHigh, welch.ciRelHigh);
  });

  it('002/AC-6.4: one-sided guardrail p-value matches the reference', () => {
    const control = conversionStats(conversion.control);
    const treatment = conversionStats(conversion.treatment);
    const greater = proportionsZTest(control, treatment, { alternative: 'greater' });
    expectClose(greater.pValue, conversion.pValueGreater);
    const less = proportionsZTest(control, treatment, { alternative: 'less' });
    expectClose(less.pValue, 1 - conversion.pValueGreater);
  });
});

describe('002 reference values: CUPED', () => {
  const control = cupedStats(cuped.control);
  const treatment = cupedStats(cuped.treatment);

  it('002/AC-8.1: cuped theta and adjusted effect match the reference', () => {
    const theta = cupedTheta([control, treatment]);
    expectClose(theta, cuped.theta);

    const result = cupedAdjust(control, treatment, theta, 'mean');
    expect(result.cuped).toBe(true);
    expectClose(result.theta ?? Number.NaN, cuped.theta);
    expectClose(result.valueControl, cuped.adjMeanControl);
    expectClose(result.valueTreatment, cuped.adjMeanTreatment);
    expectClose(result.deltaAbs, cuped.deltaAbs);
    expectClose(result.df ?? Number.NaN, cuped.df);
    expectClose(result.statistic, cuped.t);
    expectClose(result.pValue, cuped.pValue);
    expectClose(result.ciLow, cuped.ciLow);
    expectClose(result.ciHigh, cuped.ciHigh);
  });

  it('002/AC-8.3: cuped interval is narrower than the unadjusted one on correlated data', () => {
    const adjusted = cupedAdjust(control, treatment, cupedTheta([control, treatment]), 'mean');
    const plain = welchTTest(meanStats(cuped.control), meanStats(cuped.treatment));
    const adjustedWidth = adjusted.ciHigh - adjusted.ciLow;
    const plainWidth = plain.ciHigh - plain.ciLow;
    expect(adjustedWidth).toBeLessThan(plainWidth);
    // The ratio of the widths follows the standard errors of the reference (same quantile scale).
    expect(adjustedWidth / plainWidth).toBeLessThan(cuped.seAdjusted / cuped.seUnadjusted + 0.01);
  });

  it('002/AC-8.4: users without history (x = 0) are kept: n is unchanged after adjustment', () => {
    // 20% of the users have x = 0 and stay in n; dropping them would change every number below.
    const noHistoryControl = cupedStats(cupedNoHistory.control);
    const noHistoryTreatment = cupedStats(cupedNoHistory.treatment);
    expect(noHistoryControl.n).toBe(500);

    const theta = cupedTheta([noHistoryControl, noHistoryTreatment]);
    expectClose(theta, cupedNoHistory.theta);
    const result = cupedAdjust(noHistoryControl, noHistoryTreatment, theta, 'mean');
    expectClose(result.valueControl, cupedNoHistory.adjMeanControl);
    expectClose(result.valueTreatment, cupedNoHistory.adjMeanTreatment);
    expectClose(result.deltaAbs, cupedNoHistory.deltaAbs);
    expectClose(result.df ?? Number.NaN, cupedNoHistory.df);
    expectClose(result.pValue, cupedNoHistory.pValue);
    expectClose(result.ciLow, cupedNoHistory.ciLow);
    expectClose(result.ciHigh, cupedNoHistory.ciHigh);
  });
});

describe('002 reference values: CUPED on a conversion metric', () => {
  // Interpretation D6.5, to confirm with the author: Wald z on the adjusted, unpooled variance.
  const control = cupedStats(cupedConversion.control);
  const treatment = cupedStats(cupedConversion.treatment);

  it('002/AC-8.1: cuped on a conversion metric matches the reference', () => {
    const theta = cupedTheta([control, treatment]);
    expectClose(theta, cupedConversion.theta);

    const result = cupedAdjust(control, treatment, theta, 'conversion');
    expect(result.cuped).toBe(true);
    expect(result.method).toBe('z_test_proportions');
    expectClose(result.theta ?? Number.NaN, cupedConversion.theta);
    expectClose(result.valueControl, cupedConversion.adjMeanControl);
    expectClose(result.valueTreatment, cupedConversion.adjMeanTreatment);
    expectClose(result.deltaAbs, cupedConversion.deltaAbs);
    expectClose(result.statistic, cupedConversion.z);
    expectClose(result.pValue, cupedConversion.pValue);
    expectClose(result.ciLow, cupedConversion.ciLow);
    expectClose(result.ciHigh, cupedConversion.ciHigh);
  });
});

describe('002 reference values: SRM and Holm', () => {
  it('002/AC-7.1: srm chi-square matches the reference for two and three variants', () => {
    for (const row of reference.srm) {
      const result = srmTest(srmInput(row.users, row.weightsBps));
      expectClose(result.chi2, row.chi2);
      expect(result.df).toBe(row.df);
      expectClose(result.pValue, row.pValue);
      row.expected.forEach((expected, i) => {
        expectClose(result.expected[`variant-${i}`] ?? Number.NaN, expected);
      });
    }
  });

  it('002/AC-7.3: 10,000 vs 10,400 is not a mismatch; 10,000 vs 10,600 is', () => {
    const near = srmTest(srmInput([10_000, 10_400], [5000, 5000]));
    expect(near.mismatch).toBe(false);
    expectClose(near.pValue, 0.0051, 1e-2);

    const far = srmTest(srmInput([10_000, 10_600], [5000, 5000]));
    expect(far.mismatch).toBe(true);
    expectClose(far.pValue, 2.91e-5, 1e-2);

    for (const row of reference.srm) {
      expect(srmTest(srmInput(row.users, row.weightsBps)).mismatch).toBe(row.alert);
    }
  });

  it('002/AC-6.2 / 8.4: holm adjustment matches the reference and keeps input order', () => {
    for (const row of reference.holm) {
      const adjusted = holmAdjust(row.p);
      expect(adjusted).toHaveLength(row.p.length);
      row.adjusted.forEach((expected, i) => {
        expectClose(adjusted[i] ?? Number.NaN, expected);
      });
    }
    // Unsorted input: [0.01, 0.04, 0.03] must come back as [0.03, 0.06, 0.06], not sorted.
    const first = holmAdjust([0.01, 0.04, 0.03]);
    expect(first[0]).toBeLessThan(first[1] ?? 0);
  });
});

describe('002 reference values: sample size', () => {
  const [absolute, relative, mean, threeVariants] = reference.sampleSize;
  if (!absolute || !relative || !mean || !threeVariants) {
    throw new Error('reference.json is missing sample-size cases');
  }

  it('002/AC-5.1: 10% base and 1 pp mde need 14,749 users per variant', () => {
    const result = sampleSizePerVariant(sampleSizeInput(absolute));
    expect(result.perVariant).toBe(14_749);
    expect(result.total).toBe(2 * 14_749);
    expectClose(result.alphaPerComparison, 0.05);
  });

  it('002/AC-5.1: a relative mde gives the same size as the equivalent absolute mde', () => {
    const fromRelative = sampleSizePerVariant(sampleSizeInput(relative));
    const fromAbsolute = sampleSizePerVariant(sampleSizeInput(absolute));
    expect(fromRelative.perVariant).toBe(fromAbsolute.perVariant);
    expectClose(fromRelative.raw, fromAbsolute.raw);
  });

  it('002/AC-5.2: mean metric uses base mean and standard deviation', () => {
    const result = sampleSizePerVariant(sampleSizeInput(mean));
    expect(result.perVariant).toBe(mean.perVariant);
    expectClose(result.raw, mean.raw);
  });

  it('002/AC-5.3: three variants apply the multiple-comparison correction', () => {
    const result = sampleSizePerVariant(sampleSizeInput(threeVariants));
    expectClose(result.alphaPerComparison, 0.025);
    expect(result.perVariant).toBe(17_860);
    expect(result.total).toBe(3 * 17_860);
  });

  it('002/AC-5.5: every sample-size case is within 1e-6 of the reference', () => {
    for (const row of reference.sampleSize) {
      const result = sampleSizePerVariant(sampleSizeInput(row));
      expect(result.perVariant, row.case).toBe(row.perVariant);
      expectClose(result.raw, row.raw);
      expectClose(result.alphaPerComparison, row.alphaPerComparison);
    }
  });
});

describe('002 reference values: compareVariants', () => {
  it('compareVariants dispatches by metric type and sets method', () => {
    const conversionResult = compareVariants(
      'conversion',
      conversionStats(conversion.control),
      conversionStats(conversion.treatment),
    );
    expect(conversionResult.method).toBe('z_test_proportions');
    expectClose(conversionResult.pValue, conversion.pValue);

    const meanResult = compareVariants(
      'mean',
      meanStats(welch.control),
      meanStats(welch.treatment),
    );
    expect(meanResult.method).toBe('welch_t_test');
    expectClose(meanResult.pValue, welch.pValue);

    const ratioResult = compareVariants(
      'ratio',
      ratioStats(ratio.control),
      ratioStats(ratio.treatment),
    );
    expect(ratioResult.method).toBe('delta_method');
    expectClose(ratioResult.pValue, ratio.pValue);
  });

  it('002/AC-8.1: compareVariants with cuped: true matches the cuped reference', () => {
    const result = compareVariants('mean', cupedStats(cuped.control), cupedStats(cuped.treatment), {
      cuped: true,
    });
    expect(result.cuped).toBe(true);
    expectClose(result.pValue, cuped.pValue);
    expectClose(result.deltaAbs, cuped.deltaAbs);

    // A theta computed by the caller (pooled across all variants) is used as given.
    const withTheta = compareVariants(
      'mean',
      cupedStats(cuped.control),
      cupedStats(cuped.treatment),
      { cuped: true, theta: cuped.theta },
    );
    expectClose(withTheta.theta ?? Number.NaN, cuped.theta);
    expectClose(withTheta.pValue, cuped.pValue);
  });
});
