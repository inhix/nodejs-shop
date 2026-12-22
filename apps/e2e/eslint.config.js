import { createBaseConfig } from '@shop/config-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig(
  // The running stack's copy of the storefront build, and Playwright's output.
  globalIgnores(['.stack/', 'test-results/', 'playwright-report/']),
  createBaseConfig(import.meta.dirname),
  {
    // Playwright requires default exports from its config and its global setup and teardown.
    files: ['playwright.config.ts', 'stack/global-setup.ts', 'stack/global-teardown.ts'],
    rules: { 'no-restricted-exports': 'off' },
  },
);
