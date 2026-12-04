import type { SampleSizeInput, SampleSizeResult } from '@lever/schemas';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { planFromForm, sampleSizeFromForm } from '@/lib/form';
import { createExperiment } from '@/server/experiments';
import {
  calculateExperimentSampleSize,
  calculateSampleSize,
  SAMPLE_SIZE_UNAVAILABLE_MESSAGE,
} from '@/server/sample-size';

import {
  connectTestDb,
  createTestProject,
  expectCode,
  memberWith,
  type TestProject,
} from './helpers';

const conversion = {
  metricType: 'conversion',
  baseRate: 0.1,
  mde: { kind: 'relative', value: 0.1 },
  alpha: 0.05,
  power: 0.8,
  variants: 2,
};

const result: SampleSizeResult = {
  perVariant: 1234,
  total: 2468,
  alphaPerComparison: 0.05,
  raw: 1233.2,
};

const notImplemented = () => {
  throw new Error('not implemented: reserved for author');
};

describe('calculateSampleSize', () => {
  it('002/AC-5.1: passes base rate, mde, alpha and power through to stats', () => {
    const compute = vi.fn((_input: SampleSizeInput) => result);
    expect(calculateSampleSize(conversion, compute)).toEqual({ ok: true, perVariant: 1234 });
    expect(compute).toHaveBeenCalledExactlyOnceWith(conversion);
  });

  it('002/AC-5.2: a mean metric takes the mean and the standard deviation', () => {
    const compute = vi.fn((_input: SampleSizeInput) => result);
    const input = {
      metricType: 'mean',
      baseMean: 50,
      baseSd: 20,
      mde: { kind: 'absolute', value: 2 },
      alpha: 0.05,
      power: 0.8,
      variants: 2,
    };
    expect(calculateSampleSize(input, compute).ok).toBe(true);
    expect(compute).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('returns unavailable while stats is not implemented', () => {
    expect(calculateSampleSize(conversion, notImplemented)).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('does not swallow any other error', () => {
    const boom = () => {
      throw new Error('boom');
    };
    expect(() => calculateSampleSize(conversion, boom)).toThrow('boom');
  });

  it('rejects base rate 0 and 1 and negative mde', () => {
    const compute = vi.fn((_input: SampleSizeInput) => result);
    const invalid = [
      { ...conversion, baseRate: 0 },
      { ...conversion, baseRate: 1 },
      { ...conversion, mde: { kind: 'relative', value: -0.1 } },
      { ...conversion, alpha: 0.5 },
      { ...conversion, alpha: 0.0001 },
      { ...conversion, power: 0.4 },
      { ...conversion, power: 0.999 },
      { ...conversion, baseRate: Number.NaN },
      'nonsense',
    ];
    for (const input of invalid) {
      expect(calculateSampleSize(input, compute)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(compute).not.toHaveBeenCalled();
  });
});

describe('sampleSizeFromForm', () => {
  it('keeps only the fields of the chosen metric type', () => {
    const form = new FormData();
    form.set('metricType', 'conversion');
    form.set('baseRate', '0,1');
    form.set('baseSd', '3');
    form.set('mde', '0.1');
    form.set('mdeKind', 'relative');
    form.set('alpha', '0.05');
    form.set('power', '0.8');
    expect(sampleSizeFromForm(form)).toEqual({
      metricType: 'conversion',
      baseRate: 0.1,
      mde: { kind: 'relative', value: 0.1 },
      alpha: 0.05,
      power: 0.8,
    });
    expect(planFromForm(form)).toMatchObject({ mde: { kind: 'relative', value: 0.1 } });
  });
});

describe('calculateExperimentSampleSize', () => {
  const db = connectTestDb();
  let project: TestProject;
  let ref: { projectId: string };

  beforeAll(async () => {
    project = await createTestProject(db);
    ref = { projectId: project.projectId };
  });

  const { variants: _variants, ...form } = conversion;

  function experiment(key: string, variantKeys: string[]) {
    return createExperiment(project.admin, ref, {
      key,
      hypothesis: 'A hypothesis',
      variants: variantKeys.map((variant, index) => ({
        key: variant,
        weightBps: 10_000 / variantKeys.length,
        isControl: index === 0,
      })),
      segmentKey: null,
    });
  }

  it('002/AC-5.3: passes the variant count for multiple comparisons', async () => {
    const compute = vi.fn((_input: SampleSizeInput) => result);
    const two = await experiment('two-variants', ['control', 'treatment']);
    const four = await experiment('four-variants', ['control', 'a', 'b', 'c']);

    const outcome = await calculateExperimentSampleSize(project.admin, ref, four.id, form, compute);
    expect(outcome).toEqual({
      perVariant: 1234,
      mde: { kind: 'relative', value: 0.1 },
      alpha: 0.05,
      power: 0.8,
    });
    await calculateExperimentSampleSize(project.admin, ref, two.id, form, compute);
    expect(compute.mock.calls.map(([input]) => input.variants)).toEqual([4, 2]);
  });

  it('shows "cálculo ainda indisponível" while stats is not implemented', async () => {
    const created = await experiment('unavailable', ['control', 'treatment']);
    await expect(
      calculateExperimentSampleSize(project.admin, ref, created.id, form, notImplemented),
    ).rejects.toMatchObject({
      code: 'service_unavailable',
      message: SAMPLE_SIZE_UNAVAILABLE_MESSAGE,
    });
  });

  it('absurd input is a validation error and stats is never called', async () => {
    const compute = vi.fn((_input: SampleSizeInput) => result);
    const created = await experiment('absurd', ['control', 'treatment']);
    for (const bad of [
      { baseRate: 0 },
      { baseRate: 1 },
      { mde: { kind: 'relative', value: -1 } },
    ]) {
      await expect(
        calculateExperimentSampleSize(project.admin, ref, created.id, { ...form, ...bad }, compute),
      ).rejects.toMatchObject({ name: 'ZodError' });
    }
    expect(compute).not.toHaveBeenCalled();
  });

  it('a viewer can calculate, an outsider gets not found', async () => {
    const created = await experiment('viewer', ['control', 'treatment']);
    const viewer = await memberWith(project, 'viewer');
    const compute = vi.fn((_input: SampleSizeInput) => result);
    await calculateExperimentSampleSize(viewer, ref, created.id, form, compute);
    const other = await createTestProject(db);
    await expectCode(
      calculateExperimentSampleSize(other.admin, ref, created.id, form, compute),
      'not_found',
    );
  });
});
