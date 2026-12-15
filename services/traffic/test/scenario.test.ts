import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  applyLift,
  loadScenario,
  parseCheckoutScenario,
  parseScenario,
  ScenarioError,
} from '../src/scenario.js';
import { recoScenarioInput, scenarioInput } from './fixtures.js';

describe('trafficScenarioSchema', () => {
  it('002/AC-9.1: scenario accepts baseline rate, revenue distribution and history correlation', () => {
    const scenario = parseCheckoutScenario(scenarioInput());
    expect(scenario.baseline.conversionRate).toBe(0.1);
    expect(scenario.revenue).toEqual({ distribution: 'lognormal', meanCents: 18_000, sigma: 0.6 });
    expect(scenario.history).toEqual({ correlation: 0.7, enabled: true });
    expect(scenario.effects['multi-step']?.conversionLift).toEqual({
      kind: 'absolute',
      value: 0.01,
    });
  });

  it('002/AC-9.1: scenario rejects an effect for an unknown variant key', () => {
    const input = scenarioInput({
      effects: { 'three-step': { conversionLift: { kind: 'absolute', value: 0.01 } } },
    });
    expect(() => parseScenario(input)).toThrow(/effects\.three-step: unknown variant key/);
  });

  it('rejects an unknown experiment', () => {
    expect(() => parseScenario(scenarioInput({ experimentKey: 'other' }))).toThrow(
      /experimentKey: unknown experiment/,
    );
  });

  it('rejects a conversion above the share of users who reach the checkout', () => {
    const input = scenarioInput();
    (input.baseline as Record<string, number>).conversionRate = 0.5;
    expect(() => parseScenario(input)).toThrow(/baseline\.conversionRate/);
  });

  it('rejects a lift that pushes conversion out of range', () => {
    const input = scenarioInput({
      effects: { 'multi-step': { conversionLift: { kind: 'relative', value: -2 } } },
    });
    expect(() => parseScenario(input)).toThrow(/effects\.multi-step: conversion/);
  });

  it('applies absolute and relative lifts', () => {
    expect(applyLift(0.1, undefined)).toBe(0.1);
    expect(applyLift(0.1, { kind: 'absolute', value: 0.01 })).toBeCloseTo(0.11);
    expect(applyLift(100, { kind: 'relative', value: 0.2 })).toBeCloseTo(120);
  });
});

function recoInput(patch: Record<string, unknown>): Record<string, unknown> {
  const input = recoScenarioInput();
  return { ...input, recommendation: { ...(input.recommendation as object), ...patch } };
}

describe('reco-model scenario', () => {
  it('003/AC-7.1: the reco-model scenario requires latent preference and position bias settings', () => {
    const scenario = parseScenario(recoScenarioInput());
    expect(scenario.experimentKey).toBe('reco-model');
    if (scenario.experimentKey !== 'reco-model') throw new Error('unreachable');
    expect(scenario.recommendation.preference.categoryAlpha).toBe(0.3);
    expect(scenario.recommendation.positionBias.eta).toBe(1);
    expect(() => parseScenario(recoInput({ preference: undefined }))).toThrow(
      /recommendation\.preference/,
    );
    expect(() => parseScenario(recoInput({ positionBias: undefined }))).toThrow(
      /recommendation\.positionBias/,
    );
    expect(() => parseScenario(recoScenarioInput({ recommendation: undefined }))).toThrow(
      /recommendation/,
    );
  });

  it('003/AC-7.1: preference weights must add up to a positive total', () => {
    expect(() =>
      parseScenario(
        recoInput({
          preference: { categoryAlpha: 0.3, priceSigma: 0.5, wCategory: 0, wPrice: 0 },
        }),
      ),
    ).toThrow(/wCategory/);
  });

  it('003/AC-7.3: the reco-model scenario rejects per-variant effects', () => {
    const input = recoScenarioInput({
      effects: { v2: { conversionLift: { kind: 'absolute', value: 0.01 } } },
    });
    expect(() => parseScenario(input)).toThrow(/effects: .*no per-variant effects/);
  });

  it('003/AC-7.2: the reco-model scenario requires a fixed seed', () => {
    const { seed: _seed, ...withoutSeed } = recoScenarioInput();
    expect(() => parseScenario(withoutSeed)).toThrow(/seed/);
  });

  it('defaults slots and limit and validates variantModels keys', () => {
    const input = recoScenarioInput();
    const reco = { ...(input.recommendation as Record<string, unknown>) };
    delete reco.slots;
    delete reco.limit;
    const scenario = parseScenario({ ...input, recommendation: reco });
    if (scenario.experimentKey !== 'reco-model') throw new Error('unreachable');
    expect(scenario.recommendation.slots).toEqual(['home']);
    expect(scenario.recommendation.limit).toBe(8);
    expect(() => parseScenario(recoInput({ variantModels: { v3: 'x' } }))).toThrow(
      /variantModels\.v3: unknown variant key/,
    );
    expect(parseScenario(recoInput({ variantModels: { v1: 'a', v2: 'b' } }))).toBeDefined();
  });

  it('the 002 scenarios still parse unchanged', () => {
    const scenario = parseCheckoutScenario(scenarioInput());
    expect(scenario.experimentKey).toBe('checkout-layout');
    expect(() => parseCheckoutScenario(recoScenarioInput())).toThrow(/checkout-layout/);
  });
});

describe('loadScenario', () => {
  it('loads every bundled scenario', async () => {
    const dir = join(import.meta.dirname, '..', 'scenarios');
    const files = (await readdir(dir)).filter((file) => file.endsWith('.json'));
    expect(files.sort()).toEqual([
      'aa.json',
      'checkout-layout-ab.json',
      'reco-aa.json',
      'reco-model.json',
      'volume-1m.json',
    ]);
    for (const file of files) await expect(loadScenario(join(dir, file))).resolves.toBeDefined();
  });

  it('fails with a clear message for a missing file or invalid JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'traffic-'));
    await expect(loadScenario(join(dir, 'missing.json'))).rejects.toThrow(ScenarioError);
    const bad = join(dir, 'bad.json');
    await writeFile(bad, '{not json');
    await expect(loadScenario(bad)).rejects.toThrow(/cannot read scenario/);
    const invalid = join(dir, 'invalid.json');
    await writeFile(invalid, JSON.stringify({ seed: -1 }));
    await expect(loadScenario(invalid)).rejects.toThrow(/invalid scenario .*seed/);
  });
});
