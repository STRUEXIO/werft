import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['test/env.ts'],
    // Testdateien parallel – je Worker eine eigene Datenbank (test/env.ts). Die Tests warten überwiegend auf die
    // Datenbank, darum mehr Worker als Kerne (mindestens 4, höchstens 8); WERFT_TEST_WORKERS überschreibt.
    maxWorkers: Number(process.env.WERFT_TEST_WORKERS) || Math.min(8, Math.max(4, Math.floor(availableParallelism() / 2))),
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
