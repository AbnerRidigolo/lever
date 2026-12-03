import { randomUUID } from 'node:crypto';

import type { ExperimentPlan, MetricRole } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import type { Metric } from '@/server/metrics';
import { buildResultsView, type ResultsViewInput, type StoredResult } from '@/server/results';

function metric(key: string, direction: 'increase' | 'decrease' = 'increase'): Metric {
  const now = new Date('2026-11-01T00:00:00Z');
  return {
    id: randomUUID(),
    projectId: randomUUID(),
    key,
    name: key,
    type: 'conversion',
    eventName: 'order_completed',
    valueProperty: null,
    denominatorEventName: null,
    direction,
    createdAt: now,
    updatedAt: now,
  };
}

function row(m: Metric, variantKey: string, fields: Partial<StoredResult> = {}): StoredResult {
  const now = new Date('2026-11-01T00:00:00Z');
  const isControl = variantKey === 'control';
  return {
    id: randomUUID(),
    analysisRunId: 'run',
    experimentId: 'exp',
    environmentId: 'env',
    metricId: m.id,
    variantKey,
    users: 1_000,
    value: isControl ? 0.1 : 0.12,
    deltaAbs: isControl ? null : 0.02,
    deltaRel: isControl ? null : 0.2,
    ciLow: isControl ? null : 0.01,
    ciHigh: isControl ? null : 0.03,
    pValue: isControl ? null : 0.01,
    pValueAdjusted: isControl ? null : 0.01,
    cuped: false,
    method: 'z_test_proportions',
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

const plan = (plannedSampleSize: number | null): ExperimentPlan => ({
  plannedSampleSize,
  mde: null,
  alpha: 0.05,
  power: 0.8,
});

const variants = [
  { key: 'control', isControl: true },
  { key: 'treatment', isControl: false },
];

function input(
  entries: { metric: Metric; role: MetricRole }[],
  results: StoredResult[],
  overrides: Partial<ResultsViewInput> = {},
): ResultsViewInput {
  return {
    experiment: { key: 'exp', variants },
    environment: 'production',
    plan: plan(1_000),
    metrics: entries,
    results,
    srm: { pValue: 0.5, excludedUsers: 3 },
    run: { dataThrough: new Date('2026-11-30T00:00:00Z') },
    ...overrides,
  };
}

const treatmentOf = (view: ReturnType<typeof buildResultsView>, section = 0) =>
  view.sections[section]?.metrics[0]?.unadjusted.find((r) => r.variantKey === 'treatment');

describe('buildResultsView', () => {
  const conv = metric('conversion');

  it('002/AC-6.2: significant only when adjusted p < alpha and planned size reached', () => {
    const yes = buildResultsView(
      input([{ metric: conv, role: 'primary' }], [row(conv, 'control'), row(conv, 'treatment')]),
    );
    expect(treatmentOf(yes)?.significant).toBe(true);
    const no = buildResultsView(
      input(
        [{ metric: conv, role: 'primary' }],
        [row(conv, 'control'), row(conv, 'treatment', { pValueAdjusted: 0.06 })],
      ),
    );
    expect(treatmentOf(no)?.significant).toBe(false);
    const control = yes.sections[0]?.metrics[0]?.unadjusted[0];
    expect(control?.variantKey).toBe('control');
    expect(control?.significant).toBe(false);
  });

  it('002/AC-6.2: reports whether the effect goes in the desired direction', () => {
    const down = metric('latency', 'decrease');
    const view = buildResultsView(
      input(
        [
          { metric: conv, role: 'primary' },
          { metric: down, role: 'secondary' },
        ],
        [
          row(conv, 'control'),
          row(conv, 'treatment', { deltaAbs: -0.02 }),
          row(down, 'control'),
          row(down, 'treatment', { deltaAbs: -5 }),
        ],
      ),
    );
    expect(treatmentOf(view, 0)?.desiredDirection).toBe(false);
    expect(treatmentOf(view, 1)?.desiredDirection).toBe(true);
    expect(view.sections[1]?.exploratory).toBe(true);
  });

  it('002/AC-6.3: nothing is significant before the planned size', () => {
    const results = [row(conv, 'control'), row(conv, 'treatment')];
    const early = buildResultsView(
      input([{ metric: conv, role: 'primary' }], results, { plan: plan(5_000) }),
    );
    expect(early.plannedReached).toBe(false);
    expect(early.hasPlan).toBe(true);
    expect(treatmentOf(early)?.significant).toBe(false);
    const noPlan = buildResultsView(
      input([{ metric: conv, role: 'primary' }], results, { plan: plan(null) }),
    );
    expect(noPlan.plannedReached).toBe(false);
    expect(noPlan.hasPlan).toBe(false);
    expect(noPlan.progress).toBe(0);
    expect(treatmentOf(noPlan)?.significant).toBe(false);
  });

  it('002/AC-6.4: a guardrail that worsens is flagged before the planned size', () => {
    const errors = metric('errors', 'decrease');
    const view = buildResultsView(
      input(
        [{ metric: errors, role: 'guardrail' }],
        [
          row(errors, 'control'),
          row(errors, 'treatment', { deltaAbs: 0.01, pValue: 0.02, pValueAdjusted: 0.02 }),
        ],
        { plan: plan(10_000) },
      ),
    );
    const treatment = treatmentOf(view);
    expect(treatment?.guardrailWorse).toBe(true);
    expect(treatment?.significant).toBe(false);
  });

  it('002/AC-7.2: srm p 0.0009 shows the alert and clears every significance', () => {
    const view = buildResultsView(
      input([{ metric: conv, role: 'primary' }], [row(conv, 'control'), row(conv, 'treatment')], {
        srm: { pValue: 0.0009, excludedUsers: 0 },
      }),
    );
    expect(view.srmAlert).toBe(true);
    expect(treatmentOf(view)?.significant).toBe(false);
  });

  it('002/AC-7.3: srm p 0.005 does not alert', () => {
    const view = buildResultsView(
      input([{ metric: conv, role: 'primary' }], [row(conv, 'control'), row(conv, 'treatment')], {
        srm: { pValue: 0.005, excludedUsers: 0 },
      }),
    );
    expect(view.srmAlert).toBe(false);
    expect(treatmentOf(view)?.significant).toBe(true);
  });

  it('002/AC-8.2: the cuped row is primary and the unadjusted one is kept', () => {
    const view = buildResultsView(
      input(
        [{ metric: conv, role: 'primary' }],
        [
          row(conv, 'control'),
          row(conv, 'treatment'),
          row(conv, 'control', { cuped: true }),
          row(conv, 'treatment', { cuped: true, deltaAbs: 0.025 }),
        ],
      ),
    );
    const m = view.sections[0]?.metrics[0];
    expect(m?.adjusted?.[1]?.deltaAbs).toBe(0.025);
    expect(m?.unadjusted[1]?.deltaAbs).toBe(0.02);
    const plain = buildResultsView(
      input([{ metric: conv, role: 'primary' }], [row(conv, 'control'), row(conv, 'treatment')]),
    );
    expect(plain.sections[0]?.metrics[0]?.adjusted).toBeNull();
  });

  it('002/AC-5.4: progress is min variant users over planned, capped at 1', () => {
    const results = [row(conv, 'control', { users: 400 }), row(conv, 'treatment', { users: 600 })];
    const half = buildResultsView(input([{ metric: conv, role: 'primary' }], results));
    expect(half.progress).toBeCloseTo(0.4);
    const over = buildResultsView(
      input([{ metric: conv, role: 'primary' }], results, { plan: plan(100) }),
    );
    expect(over.progress).toBe(1);
    expect(over.plannedReached).toBe(true);
  });

  it('zero users and a missing control never yield NaN or significance', () => {
    const zero = buildResultsView(
      input(
        [{ metric: conv, role: 'primary' }],
        [
          row(conv, 'control', { users: 0 }),
          row(conv, 'treatment', { users: 0, deltaRel: Number.NaN, pValueAdjusted: 0.001 }),
        ],
        { plan: plan(0) },
      ),
    );
    expect(Number.isNaN(zero.progress)).toBe(false);
    expect(treatmentOf(zero)?.deltaRel).toBeNull();
    expect(treatmentOf(zero)?.significant).toBe(false);

    const unknownValue = buildResultsView(
      input(
        [{ metric: conv, role: 'primary' }],
        [row(conv, 'control'), row(conv, 'treatment', { value: Number.NaN })],
      ),
    );
    expect(treatmentOf(unknownValue)?.value).toBeNull();
    expect(unknownValue.controlKey).toBe('control');
    expect(unknownValue.experimentKey).toBe('exp');

    const noControl = buildResultsView(
      input([{ metric: conv, role: 'primary' }], [row(conv, 'treatment', { users: 5_000 })], {
        plan: plan(10),
      }),
    );
    expect(noControl.progress).toBe(0);
    expect(treatmentOf(noControl)?.significant).toBe(false);
    expect(JSON.stringify(noControl)).not.toContain('NaN');
  });

  it('results of a metric no longer on the experiment go to removedMetrics', () => {
    const old = metric('old');
    const view = buildResultsView(
      input(
        [{ metric: conv, role: 'primary' }],
        [row(conv, 'control'), row(conv, 'treatment'), row(old, 'control'), row(old, 'treatment')],
        { removed: [old] },
      ),
    );
    expect(view.removedMetrics.map((m) => m.metric.key)).toEqual(['old']);
    expect(view.sections.flatMap((s) => s.metrics.map((m) => m.metric.key))).toEqual([
      'conversion',
    ]);
  });

  it('002/AC-5.4: progress uses the smallest of three variants', () => {
    const results = [
      row(conv, 'control', { users: 900 }),
      row(conv, 'a', { users: 300 }),
      row(conv, 'b', { users: 600 }),
    ];
    const view = buildResultsView(
      input([{ metric: conv, role: 'primary' }], results, {
        experiment: {
          key: 'exp',
          variants: [
            { key: 'control', isControl: true },
            { key: 'a', isControl: false },
            { key: 'b', isControl: false },
          ],
        },
      }),
    );
    expect(view.progress).toBeCloseTo(0.3);
    expect(view.plannedReached).toBe(false);
  });

  it('002/AC-7.2: an SRM alert clears the guardrail flag and the significance together', () => {
    const errors = metric('errors', 'decrease');
    const view = buildResultsView(
      input(
        [{ metric: errors, role: 'guardrail' }],
        [
          row(errors, 'control'),
          row(errors, 'treatment', { deltaAbs: 0.01, pValue: 0.001, pValueAdjusted: 0.001 }),
        ],
        { srm: { pValue: 0.0001, excludedUsers: 0 } },
      ),
    );
    expect(view.srmAlert).toBe(true);
    expect(treatmentOf(view)?.guardrailWorse).toBe(false);
    expect(treatmentOf(view)?.significant).toBe(false);
  });

  it('002/AC-6.4: an increase guardrail is flagged when it drops', () => {
    const revenue = metric('revenue', 'increase');
    const view = buildResultsView(
      input(
        [{ metric: revenue, role: 'guardrail' }],
        [
          row(revenue, 'control'),
          row(revenue, 'treatment', { deltaAbs: -0.01, pValue: 0.02, pValueAdjusted: 0.02 }),
        ],
        { plan: plan(10_000) },
      ),
    );
    expect(treatmentOf(view)?.guardrailWorse).toBe(true);
    const better = buildResultsView(
      input(
        [{ metric: revenue, role: 'guardrail' }],
        [
          row(revenue, 'control'),
          row(revenue, 'treatment', { deltaAbs: 0.01, pValue: 0.02, pValueAdjusted: 0.02 }),
        ],
      ),
    );
    expect(treatmentOf(better)?.guardrailWorse).toBe(false);
  });

  it('002/AC-6.4: the row carries the unadjusted p the guardrail decision used', () => {
    const errors = metric('errors', 'decrease');
    const view = buildResultsView(
      input(
        [{ metric: errors, role: 'guardrail' }],
        [
          row(errors, 'control'),
          row(errors, 'treatment', { deltaAbs: 0.01, pValue: 0.02, pValueAdjusted: 0.12 }),
        ],
      ),
    );
    expect(treatmentOf(view)?.guardrailWorse).toBe(true);
    expect(treatmentOf(view)?.pValue).toBe(0.02);
    expect(treatmentOf(view)?.pValueAdjusted).toBe(0.12);
  });
});
