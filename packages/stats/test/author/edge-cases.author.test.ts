import { describe, expect, it } from 'vitest';

import { holmAdjust, proportionsZTest, ratioDeltaTest, welchTTest } from '../../src/index.js';
import {
  conversionStats,
  expectInputError,
  meanStats,
  ratioStats,
  reference,
} from './load-reference.js';

// Edge cases become a StatsInputError, never NaN or Infinity (spec 002, D7).

const { welch, ratio, conversion } = reference;

describe('002 edge cases', () => {
  it('002/AC-6.1: a variant with n < 2 is an insufficient_data error', () => {
    const tiny = meanStats({ n: 1, sumY: 3, sumY2: 9 });
    expectInputError(() => welchTTest(meanStats(welch.control), tiny), 'insufficient_data');
    expectInputError(() => welchTTest(tiny, meanStats(welch.treatment)), 'insufficient_data');

    const tinyRatio = ratioStats({ ...ratio.control, n: 1 });
    expectInputError(
      () => ratioDeltaTest(tinyRatio, ratioStats(ratio.treatment)),
      'insufficient_data',
    );

    const empty = conversionStats({ n: 0, sumY: 0 });
    expectInputError(
      () => proportionsZTest(empty, conversionStats(conversion.treatment)),
      'insufficient_data',
    );
  });

  it('002/AC-6.1: zero variance in both variants is a zero_variance error', () => {
    // Every user has y = 5 in both variants.
    const flat = meanStats({ n: 10, sumY: 50, sumY2: 250 });
    expectInputError(() => welchTTest(flat, flat), 'zero_variance');

    // Everyone converts in both variants: the control mean is 1, so only zero_variance applies.
    const all = conversionStats({ n: 1000, sumY: 1000 });
    expectInputError(() => proportionsZTest(all, all), 'zero_variance');

    // Numerator and denominator are constants per user.
    const constantRatio = ratioStats({
      n: 10,
      sumNum: 20,
      sumNum2: 40,
      sumDen: 50,
      sumDen2: 250,
      sumNumDen: 100,
    });
    expectInputError(() => ratioDeltaTest(constantRatio, constantRatio), 'zero_variance');
  });

  it('002/AC-6.1: a zero control mean makes the relative effect a zero_control_mean error', () => {
    const zeroControl = meanStats({ n: 10, sumY: 0, sumY2: 10 });
    expectInputError(
      () => welchTTest(zeroControl, meanStats(welch.treatment)),
      'zero_control_mean',
    );

    const noConversions = conversionStats({ n: 1000, sumY: 0 });
    expectInputError(
      () => proportionsZTest(noConversions, conversionStats(conversion.treatment)),
      'zero_control_mean',
    );
  });

  it('002/AC-6.1: a zero denominator in a ratio metric is an invalid_input error', () => {
    const zeroDenominator = ratioStats({ ...ratio.control, sumDen: 0, sumDen2: 0, sumNumDen: 0 });
    expectInputError(
      () => ratioDeltaTest(zeroDenominator, ratioStats(ratio.treatment)),
      'invalid_input',
    );
    expectInputError(
      () => ratioDeltaTest(ratioStats(ratio.control), zeroDenominator),
      'invalid_input',
    );
  });

  it('002/AC-6.2: holmAdjust of an empty list is an empty list', () => {
    expect(holmAdjust([])).toEqual([]);
  });

  it('002/AC-6.2: a p-value outside [0, 1] is an invalid_input error', () => {
    expectInputError(() => holmAdjust([0.01, -0.1]), 'invalid_input');
    expectInputError(() => holmAdjust([1.5]), 'invalid_input');
    expectInputError(() => holmAdjust([Number.NaN]), 'invalid_input');
  });
});
