import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    environment: 'node',
    // Integration tests start containers; the first run also pulls images.
    hookTimeout: 120_000,
    // Integration test files each run their own Postgres, in parallel, and several hash
    // passwords with Argon2 on purpose; under that load the 5 s default was too tight.
    testTimeout: 30_000,
  },
});
