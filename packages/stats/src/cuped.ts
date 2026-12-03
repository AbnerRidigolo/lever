import type { ComparisonOptions, ComparisonResult, MeanStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): CUPED variance reduction (spec 002, 8.3).
// Requirements: 002/AC-8.1, AC-8.3, AC-8.4, FR-009.

/** theta = cov(x, y) / var(x), with the variants pooled (aggregated sums) (D6.5). */
export function cupedTheta(_variants: readonly MeanStats[]): number {
  throw new Error('not implemented: reserved for author');
}

/**
 * Adjusted mean y_v - theta (x_v - x_all) and adjusted variance s2_y - 2 theta s_xy + theta^2 s2_x
 * per variant. The test is the one of the metric: Wald z for conversion (no pooling), Welch for
 * mean (D6.5).
 */
export function cupedAdjust(
  _control: MeanStats,
  _treatment: MeanStats,
  _theta: number,
  _metricType: 'conversion' | 'mean',
  _options?: Partial<ComparisonOptions>,
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
