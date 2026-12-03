import { defineConfig } from 'vitest/config';

// Tests written from the spec for the reserved code (spec 002, section 8). They fail until the
// author implements src/, so they are kept out of `pnpm test` and run with
// `pnpm --filter @lever/stats test:author`.
export default defineConfig({
  test: {
    include: ['test/author/**/*.author.test.ts'],
    testTimeout: 60_000,
  },
});
