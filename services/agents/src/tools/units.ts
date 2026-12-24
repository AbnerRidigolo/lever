import type { MetricType } from '@lever/schemas';

import type { ValueUnit } from './ledger.js';

/** Unit of the value of a metric. A ratio is a rate: `0.083` and `8.3%` are the same number. */
export function metricUnit(type: MetricType): ValueUnit {
  return type === 'mean' ? 'amount' : 'proportion';
}

/** Unit of an absolute effect, and of its interval, on a metric. */
export function effectUnit(type: MetricType): ValueUnit {
  return type === 'mean' ? 'amount' : 'points';
}
