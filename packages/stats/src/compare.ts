import type { ComparisonOptions, ComparisonResult, MetricType, VariantStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): routing and CUPED policy (spec 002, 8.3).
// Entry point of services/analysis. Requirements: 002/AC-6.1, FR-009.

/**
 * Dispatches to the test of the metric type; the CUPED policy is the author's call (D3).
 *
 * Options: `cuped` turns the CUPED adjustment on. `theta` is the CUPED coefficient. With 3 or more
 * variants, analysis passes the theta pooled across ALL variants (`cupedTheta(allVariants)`, spec
 * 8.3 and D6.5), so that every comparison against control uses the same theta. Without `theta`,
 * the function can only pool the control/treatment pair it receives.
 */
export function compareVariants(
  _metricType: MetricType,
  _control: VariantStats['stats'],
  _treatment: VariantStats['stats'],
  _options?: Partial<ComparisonOptions> & { cuped?: boolean; theta?: number },
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
