import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { defineConfig } from 'vitest/config';

// `server-only` throws when imported outside a Next.js server build, on purpose. Tests run
// server code, so they get the empty module Next.js itself uses on the server (#147).
const serverOnly = join(dirname(createRequire(import.meta.url).resolve('server-only')), 'empty.js');

export default defineConfig({
  resolve: { alias: { 'server-only': serverOnly } },
  test: {
    include: ['src/**/*.spec.ts'],
    environment: 'node',
    // Every test that reads the config needs it; those about it pass their own.
    env: { ASSETS_BASE_URL: 'https://media.test/m' },
    // Only with `pnpm test:coverage` (`--coverage`); plain `pnpm test` does not measure.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.spec.ts'],
    },
    // next-intl imports `next/server` without a file extension, which Node's ESM loader cannot
    // resolve; bundling it through Vite resolves it as Next's bundler does.
    server: { deps: { inline: ['next-intl'] } },
  },
});
