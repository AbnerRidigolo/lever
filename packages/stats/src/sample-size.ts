import type { SampleSizeInput, SampleSizeResult } from '@lever/schemas';

// RESERVED FOR THE AUTHOR (AGENTS.md): two-sample size, normal approximation, two-sided (spec 002, 8.3).
// Tests derived from the spec are in test/author/. Requirements: 002/AC-5.1 to 5.3, 5.5.

/**
 * Conversion: n = (z_{1-a'/2} + z_power)^2 (p1 q1 + p2 q2) / mde^2. Mean: n = 2 (z_{1-a'/2} +
 * z_power)^2 sd^2 / mde^2. a' = alpha / (variants - 1); rounded up; a relative mde becomes
 * absolute by multiplying by the base (D6.6).
 */
export function sampleSizePerVariant(_input: SampleSizeInput): SampleSizeResult {
  throw new Error('not implemented: reserved for author');
}
