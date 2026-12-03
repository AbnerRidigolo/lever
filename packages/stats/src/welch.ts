import type { ComparisonOptions, ComparisonResult, MeanStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): Welch t test (spec 002, 8.3).
// Requirements: 002/AC-6.1, AC-9.3, FR-009.

/**
 * Welch t test with Welch-Satterthwaite degrees of freedom and a t-quantile interval. Sample
 * variances use n - 1. Relative effect as in proportionsZTest (D6.2, D6.3).
 */
export function welchTTest(
  _control: MeanStats,
  _treatment: MeanStats,
  _options?: Partial<ComparisonOptions>,
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
