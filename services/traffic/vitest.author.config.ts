import { defineConfig } from 'vitest/config';

// Tests that need the author's assignment (@lever/evaluation) to expose users. They fail until
// the author implements it, so they stay out of `pnpm test` (same rule as the SDK, sdk plan D13).
export default defineConfig({
  test: {
    include: ['test/author/**/*.author.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
