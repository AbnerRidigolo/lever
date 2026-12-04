import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  meanStatsSchema,
  ratioStatsSchema,
  sampleSizeInputSchema,
  srmInputSchema,
  type MeanStats,
  type RatioStats,
  type SampleSizeInput,
  type SrmInput,
} from '@lever/schemas';
import { expect } from 'vitest';

import { StatsInputError, type StatsInputErrorCode } from '../../src/index.js';

interface MeanSide {
  n: number;
  sumY: number;
  sumY2?: number;
  sumX?: number;
  sumX2?: number;
  sumXY?: number;
}
type CupedSide = Required<MeanSide>;

export interface CupedReference {
  control: CupedSide;
  treatment: CupedSide;
  theta: number;
  meanXPooled: number;
  adjMeanControl: number;
  adjMeanTreatment: number;
  deltaAbs: number;
  df: number;
  t: number;
  pValue: number;
  ciLow: number;
  ciHigh: number;
  seAdjusted: number;
  seUnadjusted: number;
}

export interface Reference {
  conversion: {
    control: MeanSide;
    treatment: MeanSide;
    valueControl: number;
    valueTreatment: number;
    deltaAbs: number;
    ciLow: number;
    ciHigh: number;
    z: number;
    pValue: number;
    pValueGreater: number;
    deltaRel: number;
    ciRelLow: number;
    ciRelHigh: number;
  };
  welch: {
    control: MeanSide;
    treatment: MeanSide;
    meanControl: number;
    meanTreatment: number;
    deltaAbs: number;
    df: number;
    t: number;
    pValue: number;
    ciLow: number;
    ciHigh: number;
    deltaRel: number;
    ciRelLow: number;
    ciRelHigh: number;
  };
  ratio: {
    control: Omit<RatioStats, 'kind'>;
    treatment: Omit<RatioStats, 'kind'>;
    ratioControl: number;
    ratioTreatment: number;
    deltaAbs: number;
    z: number;
    pValue: number;
    ciLow: number;
    ciHigh: number;
  };
  cuped: CupedReference;
  cupedNoHistory: CupedReference;
  cupedConversion: Omit<CupedReference, 'df' | 't'> & { z: number };
  srm: {
    users: number[];
    weightsBps: number[];
    expected: number[];
    chi2: number;
    df: number;
    pValue: number;
    alert: boolean;
  }[];
  holm: { p: number[]; adjusted: number[] }[];
  sampleSize: {
    case: string;
    raw: number;
    perVariant: number;
    alphaPerComparison: number;
    [key: string]: unknown;
  }[];
}

const referencePath = resolve(import.meta.dirname, '../fixtures/reference.json');

/** Expected values of generate.py; the tolerance against them is 1e-6 relative (spec 8.6). */
export const reference = JSON.parse(readFileSync(referencePath, 'utf8')) as Reference;

/** Conversion outcomes are 0 or 1, so sum(y^2) equals sum(y). */
export function conversionStats(side: MeanSide): MeanStats {
  return meanStatsSchema.parse({
    kind: 'mean',
    n: side.n,
    sumY: side.sumY,
    sumY2: side.sumY,
    cuped: null,
  });
}

export function meanStats(side: MeanSide): MeanStats {
  return meanStatsSchema.parse({
    kind: 'mean',
    n: side.n,
    sumY: side.sumY,
    sumY2: side.sumY2,
    cuped: null,
  });
}

export function cupedStats(side: CupedSide): MeanStats {
  return meanStatsSchema.parse({
    kind: 'mean',
    n: side.n,
    sumY: side.sumY,
    sumY2: side.sumY2,
    cuped: { sumX: side.sumX, sumX2: side.sumX2, sumXY: side.sumXY },
  });
}

export function ratioStats(side: Omit<RatioStats, 'kind'>): RatioStats {
  return ratioStatsSchema.parse({ kind: 'ratio', ...side });
}

export function srmInput(users: readonly number[], weightsBps: readonly number[]): SrmInput {
  return srmInputSchema.parse({
    variants: users.map((count, i) => ({
      variantKey: `variant-${i}`,
      users: count,
      weightBps: weightsBps[i],
    })),
  });
}

export function sampleSizeInput(row: Reference['sampleSize'][number]): SampleSizeInput {
  const {
    case: _case,
    raw: _raw,
    perVariant: _perVariant,
    alphaPerComparison: _apc,
    ...input
  } = row;
  return sampleSizeInputSchema.parse(input);
}

/** Relative comparison (spec 8.6); an expected 0 needs an actual within 1e-12. */
export function expectClose(actual: number, expected: number, relativeTolerance = 1e-6): void {
  const diff = Math.abs(actual - expected);
  const allowed = expected === 0 ? 1e-12 : relativeTolerance * Math.abs(expected);
  expect(
    diff <= allowed,
    `expected ${actual} to be within ${relativeTolerance} (relative) of ${expected}`,
  ).toBe(true);
}

/**
 * Expects a StatsInputError with the given code. Any other error is rethrown as is, so the
 * scaffold fails with its "not implemented" message instead of a confusing assertion diff.
 */
export function expectInputError(run: () => unknown, code: StatsInputErrorCode): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  if (thrown === undefined) {
    expect.fail(`expected a StatsInputError (${code}), but nothing was thrown`);
  }
  if (!(thrown instanceof StatsInputError)) {
    throw thrown instanceof Error ? thrown : new Error('a non-error value was thrown');
  }
  expect(thrown.code).toBe(code);
}
