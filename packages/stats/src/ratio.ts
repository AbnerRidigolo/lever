import type { ComparisonOptions, ComparisonResult, RatioStats } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): ratio metrics by the delta method (spec 002, 8.3).
// Requirements: 002/AC-6.1, AC-7.3, FR-009.

/**
 * R = sum(num) / sum(den); Var(R) = (s2_num / mu_d^2 - 2 mu_n s_nd / mu_d^3 + mu_n^2 s2_den /
 * mu_d^4) / n (D6.4). z test on the difference of two ratios.
 */
export function ratioDeltaTest(
  _control: RatioStats,
  _treatment: RatioStats,
  _options?: Partial<ComparisonOptions>,
): ComparisonResult {
  throw new Error('not implemented: reserved for author');
}
