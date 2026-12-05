import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Tests of the author's code (ranking.ts, popularity.ts) fail until the author writes it.
    exclude: ['test/author/**'],
    globalSetup: ['test/global-setup.ts'],
    // All files share one Postgres and one SeaweedFS container.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 240_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        // Only run as entry points.
        'src/main.ts',
        'src/telemetry.ts',
        // Reserved for the author (NFR-007).
        'src/ranking.ts',
        'src/popularity.ts',
      ],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
