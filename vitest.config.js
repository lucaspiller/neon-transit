import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts'],
    // The simulation runs a city through hours of game time; under a full parallel run that takes a while.
    testTimeout: 30_000,
  },
});
