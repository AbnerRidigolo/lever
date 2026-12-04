import { describe, expect, it } from 'vitest';

import {
  cupedAdjust,
  cupedTheta,
  proportionsZTest,
  sampleSizePerVariant,
  welchTTest,
} from '../../src/index.js';
import { mulberry32, simulateConversionStats, simulateMeanStats } from './simulate.js';

const RUNS = 1000;

function variance(values: readonly number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1);
}

describe('002 seeded simulations', () => {
  it('002/AC-9.2: 1,000 a/a experiments at alpha 0.05 give 3.6% to 6.4% false positives', () => {
    const rng = mulberry32(2002);
    let falsePositives = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const control = simulateConversionStats({ n: 5000, p: 0.1 }, rng);
      const treatment = simulateConversionStats({ n: 5000, p: 0.1 }, rng);
      if (proportionsZTest(control, treatment, { alpha: 0.05 }).pValue < 0.05) {
        falsePositives += 1;
      }
    }
    const rate = falsePositives / RUNS;
    expect(rate).toBeGreaterThanOrEqual(0.036);
    expect(rate).toBeLessThanOrEqual(0.064);
  });

  it('002/AC-9.3: 95% intervals contain the injected effect in 93.6% to 96.4% of 1,000 runs', () => {
    const rng = mulberry32(2003);
    const effect = 0.3;
    let covered = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const control = simulateMeanStats({ n: 2000, mean: 10, sd: 5 }, rng);
      const treatment = simulateMeanStats({ n: 2000, mean: 10 + effect, sd: 5 }, rng);
      const result = welchTTest(control, treatment, { alpha: 0.05 });
      if (result.ciLow <= effect && effect <= result.ciHigh) {
        covered += 1;
      }
    }
    const rate = covered / RUNS;
    expect(rate).toBeGreaterThanOrEqual(0.936);
    expect(rate).toBeLessThanOrEqual(0.964);
  });

  it('002/AC-9.4: with the planned size for power 0.8, 200 runs detect the effect 74% to 86% of the time', () => {
    const { perVariant } = sampleSizePerVariant({
      metricType: 'conversion',
      baseRate: 0.1,
      mde: { kind: 'absolute', value: 0.01 },
      alpha: 0.05,
      power: 0.8,
      variants: 2,
    });
    expect(perVariant).toBe(14_749);

    const rng = mulberry32(2004);
    const runs = 200;
    let detected = 0;
    for (let run = 0; run < runs; run += 1) {
      const control = simulateConversionStats({ n: perVariant, p: 0.1 }, rng);
      const treatment = simulateConversionStats({ n: perVariant, p: 0.11 }, rng);
      const result = proportionsZTest(control, treatment, { alpha: 0.05 });
      if (result.pValue < 0.05 && result.deltaAbs > 0) {
        detected += 1;
      }
    }
    const rate = detected / runs;
    expect(rate).toBeGreaterThanOrEqual(0.74);
    expect(rate).toBeLessThanOrEqual(0.86);
  });

  it('002/AC-8.3 (8.6): with correlation 0.7, cuped cuts effect variance by at least 40% and stays unbiased within 2 standard errors over 1,000 runs', () => {
    const rng = mulberry32(2005);
    const effect = 0.3;
    const covariate = { rho: 0.7, xMean: 5, xSd: 2 };
    const adjustedEffects: number[] = [];
    const plainEffects: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const control = simulateMeanStats({ n: 500, mean: 10, sd: 3, ...covariate }, rng);
      const treatment = simulateMeanStats({ n: 500, mean: 10 + effect, sd: 3, ...covariate }, rng);
      const theta = cupedTheta([control, treatment]);
      adjustedEffects.push(cupedAdjust(control, treatment, theta, 'mean').deltaAbs);
      plainEffects.push(welchTTest(control, treatment).deltaAbs);
    }
    const adjustedVariance = variance(adjustedEffects);
    expect(adjustedVariance).toBeLessThanOrEqual(0.6 * variance(plainEffects));

    const adjustedMean = adjustedEffects.reduce((sum, v) => sum + v, 0) / RUNS;
    const standardError = Math.sqrt(adjustedVariance / RUNS);
    expect(Math.abs(adjustedMean - effect)).toBeLessThanOrEqual(2 * standardError);
  });
});
