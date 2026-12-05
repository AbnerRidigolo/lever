import { defineConfig } from 'vitest/config';

// Tests of the author's ranking and popularity (spec 003, section 8.1). They fail until the author
// implements `src/ranking.ts` and `src/popularity.ts`, so they stay out of `pnpm test`.
export default defineConfig({
  test: {
    include: ['test/author/**/*.author.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 240_000,
  },
});
