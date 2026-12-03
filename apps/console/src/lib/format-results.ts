import type { MetricType } from '@lever/schemas';

const LOCALE = 'pt-BR';
const MISSING = '—';

function number(value: number, options: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(LOCALE, options).format(value);
}

function usable(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

/** A plain count, with thousands separators. */
export function formatUsers(value: number): string {
  return number(value, { maximumFractionDigits: 0 });
}

/** A fraction as a percentage (0.1234 becomes "12,34%"). */
export function formatPercent(value: number | null, digits = 2): string {
  if (!usable(value)) return MISSING;
  return `${number(value * 100, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

/** A relative effect, always signed ("+12,30%"). */
export function formatRelative(value: number | null): string {
  if (!usable(value)) return MISSING;
  const text = formatPercent(value);
  return value > 0 ? `+${text}` : text;
}

function formatPlain(value: number, signed: boolean): string {
  const text = number(value, { maximumSignificantDigits: 4 });
  return signed && value > 0 ? `+${text}` : text;
}

/** The value of a metric: conversion is a percentage, the others a number. */
export function formatMetricValue(type: MetricType, value: number | null): string {
  if (!usable(value)) return MISSING;
  return type === 'conversion' ? formatPercent(value) : formatPlain(value, false);
}

function formatPoints(value: number, signed = false): string {
  return `${number(value * 100, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    ...(signed ? { signDisplay: 'exceptZero' as const } : {}),
  })} p.p.`;
}

/** An absolute effect: percentage points for conversion, a signed number for the others. */
export function formatMetricEffect(type: MetricType, value: number | null): string {
  if (!usable(value)) return MISSING;
  return type === 'conversion' ? formatPoints(value, true) : formatPlain(value, true);
}

/** The 95% confidence interval as "[low, high]". */
export function formatInterval(type: MetricType, low: number | null, high: number | null): string {
  if (!usable(low) || !usable(high)) return MISSING;
  // The interval is that of the effect: percentage points for conversion.
  const format = (value: number) =>
    type === 'conversion' ? formatPoints(value) : formatPlain(value, false);
  return `[${format(low)}, ${format(high)}]`;
}

/** A p-value with 3 to 4 significant digits; very small values collapse to "< 0,0001". */
export function formatPValue(value: number | null): string {
  if (!usable(value)) return MISSING;
  if (value < 0.0001) return '< 0,0001';
  return number(value, { minimumSignificantDigits: 3, maximumSignificantDigits: 4 });
}

export function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(value);
}
