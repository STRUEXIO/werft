import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['test/env.ts'],
    // Test files in parallel – each worker has its own database (test/env.ts).
    // Database, therefore more workers than cores (at least 4, maximum 8); WERFT_TEST_WORKERS overwrites.
    maxWorkers: Number(process.env.WERFT_TEST_WORKERS) || Math.min(8, Math.max(4, Math.floor(availableParallelism() / 2))),
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
