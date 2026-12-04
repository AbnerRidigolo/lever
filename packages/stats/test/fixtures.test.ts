import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  meanStatsSchema,
  ratioStatsSchema,
  sampleSizeInputSchema,
  srmInputSchema,
} from '@lever/schemas';
import { describe, expect, it } from 'vitest';

const fixturesDir = resolve(import.meta.dirname, 'fixtures');
const referencePath = resolve(fixturesDir, 'reference.json');
const generatorPath = resolve(fixturesDir, 'generate.py');

interface MeanSide {
  n: number;
  sumY: number;
  sumY2?: number;
  sumX?: number;
  sumX2?: number;
  sumXY?: number;
}
interface SampleSizeCase {
  case: string;
  metricType: 'conversion' | 'mean';
  [key: string]: unknown;
}
interface Reference {
  conversion: { control: MeanSide; treatment: MeanSide };
  welch: { control: MeanSide; treatment: MeanSide };
  ratio: { control: Record<string, number>; treatment: Record<string, number> };
  cuped: { control: Required<MeanSide>; treatment: Required<MeanSide> };
  cupedNoHistory: { control: Required<MeanSide>; treatment: Required<MeanSide> };
  cupedConversion: { control: Required<MeanSide>; treatment: Required<MeanSide> };
  srm: { users: number[]; weightsBps: number[] }[];
  sampleSize: SampleSizeCase[];
}

const reference = JSON.parse(readFileSync(referencePath, 'utf8')) as Reference;

// Floats may differ in the last digits across platforms, so compare them with a relative tolerance.
const FLOAT_TOLERANCE = 1e-9;

function expectClose(actual: unknown, expected: unknown, path: string): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    const diff = Math.abs((actual as number) - expected);
    expect(diff <= FLOAT_TOLERANCE * Math.abs(expected) || diff <= 1e-15, path).toBe(true);
  } else if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, path).toBe(expected.length);
    expected.forEach((item, i) => {
      expectClose((actual as unknown[])[i], item, `${path}[${i}]`);
    });
  } else if (typeof expected === 'object' && expected !== null) {
    expect(typeof actual, path).toBe('object');
    const actualRecord = actual as Record<string, unknown>;
    expect(Object.keys(actualRecord).sort(), path).toEqual(Object.keys(expected).sort());
    for (const [key, value] of Object.entries(expected)) {
      expectClose(actualRecord[key], value, `${path}.${key}`);
    }
  } else {
    expect(actual, path).toEqual(expected);
  }
}

const python = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const hasPython = python.status === 0;

describe('reference fixtures', () => {
  it('every reference input parses with @lever/schemas', () => {
    const { conversion, welch, ratio, cuped, cupedNoHistory, cupedConversion } = reference;

    // A conversion outcome is 0 or 1, so sum(y^2) equals sum(y).
    for (const side of [conversion.control, conversion.treatment]) {
      expect(
        meanStatsSchema.parse({
          kind: 'mean',
          n: side.n,
          sumY: side.sumY,
          sumY2: side.sumY,
          cuped: null,
        }),
      ).toBeDefined();
    }
    for (const side of [welch.control, welch.treatment]) {
      expect(meanStatsSchema.parse({ kind: 'mean', cuped: null, ...side })).toBeDefined();
    }
    for (const side of [
      cuped.control,
      cuped.treatment,
      cupedNoHistory.control,
      cupedNoHistory.treatment,
      cupedConversion.control,
      cupedConversion.treatment,
    ]) {
      const { sumX, sumX2, sumXY, ...rest } = side;
      expect(
        meanStatsSchema.parse({ kind: 'mean', ...rest, cuped: { sumX, sumX2, sumXY } }),
      ).toBeDefined();
    }
    for (const side of [ratio.control, ratio.treatment]) {
      expect(ratioStatsSchema.parse({ kind: 'ratio', ...side })).toBeDefined();
    }
    for (const input of reference.srm) {
      expect(
        srmInputSchema.parse({
          variants: input.users.map((users, i) => ({
            variantKey: `variant-${i}`,
            users,
            weightBps: input.weightsBps[i],
          })),
        }),
      ).toBeDefined();
    }
    for (const {
      case: _case,
      raw: _raw,
      perVariant: _perVariant,
      alphaPerComparison: _apc,
      ...rest
    } of reference.sampleSize) {
      expect(sampleSizeInputSchema.parse(rest)).toBeDefined();
    }
  });

  it.skipIf(!hasPython)('reference.json is what generate.py prints', () => {
    const run = spawnSync('python3', [generatorPath], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expectClose(JSON.parse(run.stdout) as unknown, reference, '$');
  });
});
