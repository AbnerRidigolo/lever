import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { applyLift, loadScenario, parseScenario, ScenarioError } from '../src/scenario.js';
import { scenarioInput } from './fixtures.js';

describe('trafficScenarioSchema', () => {
  it('002/AC-9.1: scenario accepts baseline rate, revenue distribution and history correlation', () => {
    const scenario = parseScenario(scenarioInput());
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

describe('loadScenario', () => {
  it('loads every bundled scenario', async () => {
    const dir = join(import.meta.dirname, '..', 'scenarios');
    const files = (await readdir(dir)).filter((file) => file.endsWith('.json'));
    expect(files.sort()).toEqual(['aa.json', 'checkout-layout-ab.json', 'volume-1m.json']);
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
