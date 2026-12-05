import { metricInputSchema, segmentConditionSchema } from '@lever/schemas';
import { describe, expect, it } from 'vitest';

import {
  bpsToPercent,
  formatRuleValue,
  metricFromForm,
  parseFlagValue,
  parseRuleValue,
  planFromForm,
  percentToBps,
  variantModelsFromForm,
  variantModelsInputSchema,
} from '@/lib/form';

describe('form parsing', () => {
  it('converts percentages to basis points and back', () => {
    expect(percentToBps('10')).toBe(1_000);
    expect(percentToBps('12.5')).toBe(1_250);
    expect(percentToBps('')).toBeNaN();
    expect(percentToBps('abc')).toBeNaN();
    expect(bpsToPercent(1_250)).toBe('12.5');
  });

  it('AC-1.4: parses a value per flag type, leaving invalid text for the schema to reject', () => {
    expect(parseFlagValue('boolean', 'true')).toBe(true);
    expect(parseFlagValue('boolean', 'maybe')).toBe('maybe');
    expect(parseFlagValue('number', '3.5')).toBe(3.5);
    expect(parseFlagValue('number', 'abc')).toBeNaN();
    expect(parseFlagValue('string', '12')).toBe('12');
    expect(parseFlagValue('json', '{"a":1}')).toEqual({ a: 1 });
    expect(parseFlagValue('json', '{nope')).toBe('{nope');
  });

  it('AC-4.2: builds a value in the shape each operator requires', () => {
    const cases = [
      ['equals', 'BR', 'BR'],
      ['equals', '18', 18],
      ['not_equals', 'true', true],
      ['in', 'mobile, tablet', ['mobile', 'tablet']],
      ['not_in', '1, 2', [1, 2]],
      ['greater_than', '18', 18],
      ['less_than', '99.9', 99.9],
      ['contains', '@example.com', '@example.com'],
    ] as const;
    for (const [operator, raw, expected] of cases) {
      const value = parseRuleValue(operator, raw);
      expect(value).toEqual(expected);
      expect(segmentConditionSchema.safeParse({ attribute: 'a', operator, value }).success).toBe(
        true,
      );
    }
  });

  it('formats a rule value for editing', () => {
    expect(formatRuleValue(['a', 'b'])).toBe('a, b');
    expect(formatRuleValue(18)).toBe('18');
  });

  it('002/AC-4.1: sends only the fields of the chosen metric type', () => {
    const form = (fields: Record<string, string>) => {
      const data = new FormData();
      for (const [name, value] of Object.entries({
        key: 'm',
        name: 'M',
        eventName: 'order_completed',
        direction: 'increase',
        valueProperty: 'total',
        denominatorEventName: 'session_started',
        ...fields,
      })) {
        data.set(name, value);
      }
      return data;
    };

    const conversion = metricFromForm(form({ type: 'conversion' }));
    expect(conversion).not.toHaveProperty('valueProperty');
    expect(conversion).not.toHaveProperty('denominatorEventName');
    expect(metricInputSchema.safeParse(conversion).success).toBe(true);

    const mean = metricFromForm(form({ type: 'mean' }));
    expect(mean).toHaveProperty('valueProperty', 'total');
    expect(mean).not.toHaveProperty('denominatorEventName');
    expect(metricInputSchema.safeParse(mean).success).toBe(true);

    const ratio = metricFromForm(form({ type: 'ratio' }));
    expect(ratio).toHaveProperty('denominatorEventName', 'session_started');
    expect(ratio).not.toHaveProperty('valueProperty');
    expect(metricInputSchema.safeParse(ratio).success).toBe(true);

    expect(
      metricInputSchema.safeParse(metricFromForm(form({ type: 'mean', valueProperty: '' })))
        .success,
    ).toBe(false);
    expect(metricInputSchema.safeParse(metricFromForm(form({ type: 'bogus' }))).success).toBe(
      false,
    );
  });
});

describe('planFromForm', () => {
  const form = (plannedSampleSize: string) => {
    const data = new FormData();
    data.set('plannedSampleSize', plannedSampleSize);
    data.set('mde', '');
    data.set('alpha', '0,05');
    data.set('power', '0,8');
    return planFromForm(data) as { plannedSampleSize: number | null; alpha: number };
  };

  it('002/AC-5.4: a separator in the sample size is rejected, never read as 1', () => {
    expect(form('1000').plannedSampleSize).toBe(1000);
    expect(form('').plannedSampleSize).toBeNull();
    expect(form('1,000').plannedSampleSize).toBeNaN();
    expect(form('1.000').plannedSampleSize).toBeNaN();
    expect(form('12 000').plannedSampleSize).toBeNaN();
    expect(form('0,05').alpha).toBe(0.05);
  });
});

describe('variantModelsFromForm', () => {
  it('003/AC-6.1: reads one pair per variant and skips variants left empty', () => {
    const form = new FormData();
    form.set('twoTower:v1', 'v1');
    form.set('ranker:v1', 'v1');
    form.set('twoTower:v2', '');
    form.set('ranker:v2', '');
    form.set('twoTower:v3', 'v2');
    form.set('ranker:v3', '');
    expect(variantModelsFromForm(form)).toEqual({
      variants: [
        { variantKey: 'v1', twoTowerVersion: 'v1', rankerVersion: 'v1' },
        { variantKey: 'v3', twoTowerVersion: 'v2', rankerVersion: '' },
      ],
    });
    expect(variantModelsInputSchema.safeParse(variantModelsFromForm(form)).success).toBe(false);
  });
});
