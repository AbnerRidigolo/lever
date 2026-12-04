// RESERVED FOR THE AUTHOR (AGENTS.md): Holm-Bonferroni adjustment (spec 002, 8.4).
// Requirements: 002/AC-6.2, section 8.4, FR-009.

/**
 * Adjusted p_(i) = max over j <= i of min(1, (m - j + 1) p_(j)). Keeps the input order, is
 * monotonic and capped at 1 (D6.8).
 */
export function holmAdjust(_pValues: readonly number[]): number[] {
  throw new Error('not implemented: reserved for author');
}
