import { defineConfig } from 'vitest/config';

// Tests that need the author's code: the assignment (@lever/evaluation) to expose users, and the
// statistics (@lever/stats) for the reco A/A (spec 003, 8.5). They fail until the author
// implements it, so they stay out of `pnpm test` (same rule as the SDK, sdk plan D13).
export default defineConfig({
  test: {
    include: ['test/author/**/*.author.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
