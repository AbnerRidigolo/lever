import { describe, expect, it } from 'vitest';

import { experimentResultSchema } from './analysis.js';
import {
  comparisonResultSchema,
  sampleSizeInputSchema,
  sampleSizeResultSchema,
  srmResultSchema,
} from './stats.js';

const conversionInput = {
  metricType: 'conversion',
  baseRate: 0.1,
  mde: { kind: 'absolute', value: 0.01 },
  alpha: 0.05,
  power: 0.8,
  variants: 2,
};

const meanInput = {
  metricType: 'mean',
  baseMean: 50,
  baseSd: 20,
  mde: { kind: 'relative', value: 0.05 },
  variants: 2,
};

describe('sample size input', () => {
  it('002/AC-5.1: sample-size input accepts base 10%, absolute mde 0.01, alpha 0.05, power 0.8', () => {
    const parsed = sampleSizeInputSchema.parse(conversionInput);
    expect(parsed.alpha).toBe(0.05);
    expect(parsed.power).toBe(0.8);
  });

  it('applies the default alpha and power', () => {
    const { alpha: _a, power: _p, ...rest } = conversionInput;
    expect(sampleSizeInputSchema.parse(rest)).toMatchObject({ alpha: 0.05, power: 0.8 });
  });

  it('002/AC-5.2: mean input requires a positive base standard deviation', () => {
    expect(sampleSizeInputSchema.safeParse(meanInput).success).toBe(true);
    expect(sampleSizeInputSchema.safeParse({ ...meanInput, baseSd: 0 }).success).toBe(false);
    expect(sampleSizeInputSchema.safeParse({ ...meanInput, baseSd: -1 }).success).toBe(false);
  });

  it('rejects a relative mde on a zero base mean', () => {
    expect(sampleSizeInputSchema.safeParse({ ...meanInput, baseMean: 0 }).success).toBe(false);
    expect(
      sampleSizeInputSchema.safeParse({
        ...meanInput,
        baseMean: 0,
        mde: { kind: 'absolute', value: 1 },
      }).success,
    ).toBe(true);
  });

  it('002/AC-5.3: variants must be at least 2', () => {
    expect(sampleSizeInputSchema.safeParse({ ...conversionInput, variants: 1 }).success).toBe(
      false,
    );
    expect(sampleSizeInputSchema.safeParse({ ...conversionInput, variants: 3 }).success).toBe(true);
    expect(sampleSizeInputSchema.safeParse({ ...conversionInput, variants: 2.5 }).success).toBe(
      false,
    );
  });

  it('rejects base rate 0 and 1, negative mde, alpha 0.25 and power 0.995', () => {
    for (const bad of [
      { baseRate: 0 },
      { baseRate: 1 },
      { mde: { kind: 'absolute', value: -0.01 } },
      { alpha: 0.25 },
      { power: 0.995 },
    ]) {
      expect(sampleSizeInputSchema.safeParse({ ...conversionInput, ...bad }).success).toBe(false);
    }
  });

  it('rejects a conversion base plus absolute mde at or above 1', () => {
    const near = { ...conversionInput, baseRate: 0.95 };
    expect(
      sampleSizeInputSchema.safeParse({ ...near, mde: { kind: 'absolute', value: 0.05 } }).success,
    ).toBe(false);
    expect(
      sampleSizeInputSchema.safeParse({ ...near, mde: { kind: 'absolute', value: 0.04 } }).success,
    ).toBe(true);
  });
});

describe('result schemas', () => {
  const comparison = {
    method: 'welch_t_test',
    valueControl: 10,
    valueTreatment: 11,
    deltaAbs: 1,
    deltaRel: 0.1,
    ciLow: 0.2,
    ciHigh: 1.8,
    ciRelLow: 0.02,
    ciRelHigh: 0.18,
    statistic: 2.4,
    df: 1998.4,
    pValue: 0.016,
    cuped: false,
    theta: null,
  };

  it('comparison result fields map onto experimentResultSchema', () => {
    const parsed = comparisonResultSchema.parse(comparison);
    const row = experimentResultSchema.parse({
      metricKey: 'avg-order-value',
      variantKey: 'treatment',
      users: 1000,
      value: parsed.valueTreatment,
      deltaAbs: parsed.deltaAbs,
      deltaRel: parsed.deltaRel,
      ciLow: parsed.ciLow,
      ciHigh: parsed.ciHigh,
      pValue: parsed.pValue,
      pValueAdjusted: null,
      cuped: parsed.cuped,
      method: parsed.method,
    });
    expect(row.method).toBe('welch_t_test');
  });

  it('accepts sample-size and srm results', () => {
    expect(
      sampleSizeResultSchema.safeParse({
        perVariant: 14749,
        total: 29498,
        alphaPerComparison: 0.05,
        raw: 14748.1,
      }).success,
    ).toBe(true);
    expect(
      srmResultSchema.safeParse({
        chi2: 7.8,
        df: 1,
        pValue: 0.0051,
        expected: { control: 10200, treatment: 10200 },
        mismatch: false,
      }).success,
    ).toBe(true);
  });
});
