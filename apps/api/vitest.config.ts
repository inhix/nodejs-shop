import { configDefaults, defineConfig } from 'vitest/config';

const INTEGRATION = ['src/**/*.int.spec.ts', 'test/**/*.int.spec.ts'];

export default defineConfig({
  test: {
    environment: 'node',
    // Only with `pnpm test:coverage` (`--coverage`); plain `pnpm test` does not measure.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      // The modules where a mistake costs money or breaks the law (#451); CI fails below these.
      // Set 1 to 3 points under the coverage measured on 2026-12-24. Only ever raise them.
      thresholds: {
        'src/checkout/**': { lines: 97, branches: 90 },
        'src/payments/**': { lines: 96, branches: 88 },
        'src/orders/**': { lines: 97, branches: 86 },
        'src/inventory/**': { lines: 99, branches: 83 },
        'src/fiscalization/**': { lines: 93, branches: 80 },
      },
    },
    // Some integration tests still start containers of their own; the first run also pulls
    // images.
    hookTimeout: 120_000,
    // Integration test files run in parallel against real Postgres, and several hash
    // passwords with Argon2 on purpose; under that load the 5 s default was too tight.
    testTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
          exclude: [...configDefaults.exclude, ...INTEGRATION],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: INTEGRATION,
          // One Postgres and one migrated template for the run (test/support/global-setup.ts).
          // A project's globalSetup runs only when one of its files is selected, so unit runs
          // do not need Docker.
          globalSetup: ['test/support/global-setup.ts'],
        },
      },
    ],
  },
});
