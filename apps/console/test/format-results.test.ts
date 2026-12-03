import { describe, expect, it } from 'vitest';

import {
  formatInterval,
  formatMetricEffect,
  formatMetricValue,
  formatPValue,
  formatRelative,
} from '@/lib/format-results';

describe('results formatting', () => {
  it('002/AC-6.1: shows conversion as a percentage and the effect in percentage points', () => {
    expect(formatMetricValue('conversion', 0.1234)).toBe('12,34%');
    expect(formatMetricEffect('conversion', 0.012)).toBe('+1,20 p.p.');
    expect(formatMetricEffect('conversion', -0.005)).toBe('-0,50 p.p.');
  });

  it('002/AC-6.1: shows the relative effect signed and the interval as [low, high]', () => {
    expect(formatRelative(0.123)).toBe('+12,30%');
    expect(formatRelative(-0.05)).toBe('-5,00%');
    expect(formatInterval('conversion', 0.01, 0.0345)).toBe('[1,00%, 3,45%]');
    expect(formatInterval('mean', 1.234567, 2.5)).toBe('[1,235, 2,5]');
  });

  it('002/AC-6.1: shows p-values with 3 to 4 significant digits', () => {
    expect(formatPValue(0.0432)).toBe('0,0432');
    expect(formatPValue(0.05)).toBe('0,0500');
    expect(formatPValue(0.123456)).toBe('0,1235');
    expect(formatPValue(0.00001)).toBe('< 0,0001');
  });

  it('002/AC-6.5: never prints NaN or Infinity', () => {
    expect(formatPValue(Number.NaN)).toBe('—');
    expect(formatRelative(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatMetricValue('mean', null)).toBe('—');
    expect(formatInterval('mean', null, 1)).toBe('—');
  });
});
