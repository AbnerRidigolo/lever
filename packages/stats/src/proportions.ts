import type { ComparisonOptions, ComparisonResult, MeanStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): two-proportion z test (spec 002, 8.3).
// Requirements: 002/AC-6.1, AC-6.4, AC-9.2, AC-9.4, FR-009.

/**
 * z test with the pooled variance (p = (y_c + y_t) / (n_c + n_t)) for the p-value and a Wald
 * interval with separate variances. Relative effect: delta / control mean, delta-method interval
 * with a normal quantile (D6.1 to D6.3).
 */
export function proportionsZTest(
  _control: MeanStats,
  _treatment: MeanStats,
  _options?: Partial<ComparisonOptions>,
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
