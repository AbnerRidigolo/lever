import type { ComparisonOptions, ComparisonResult, MetricType, VariantStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): routing and CUPED policy (spec 002, 8.3).
// Entry point of services/analysis. Requirements: 002/AC-6.1, FR-009.

/** Dispatches to the test of the metric type; the CUPED policy is the author's call (D3). */
export function compareVariants(
  _metricType: MetricType,
  _control: VariantStats['stats'],
  _treatment: VariantStats['stats'],
  _options?: Partial<ComparisonOptions> & { cuped?: boolean },
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
