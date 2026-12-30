import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts'],
    // Generates the cities most test files share once, before any test runs (see testCity).
    globalSetup: ['packages/cli/src/test-cities.setup.ts'],
    // The simulation runs a city through hours of game time, and generating a city takes seconds.
    // Timeouts are several times what a test takes on an idle machine, so a parallel run beside
    // dev servers doesn't fail them; a test that hangs still does.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
