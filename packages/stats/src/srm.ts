import type { SrmInput, SrmResult } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): sample ratio mismatch check (spec 002, 8.3).
// Requirements: 002/AC-7.1, AC-7.2, FR-009.

/**
 * Chi-square goodness of fit: expected = total * weightBps / 10,000, df = k - 1 (D6.7).
 * mismatch is true when the p-value is below SRM_P_VALUE_THRESHOLD.
 */
export function srmTest(_input: SrmInput): SrmResult {
  throw new Error('not implemented: reserved for author');
}
