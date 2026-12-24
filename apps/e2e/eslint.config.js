import { createBaseConfig, withoutTypes } from '@shop/config-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig(
  // The running stack's copy of the storefront build, and Playwright's output.
  globalIgnores(['.stack/', '.load/', 'test-results/', 'playwright-report/']),
  createBaseConfig(import.meta.dirname),
  {
    // Playwright requires default exports from its config and its global setup and teardown.
    files: ['playwright.config.ts', 'stack/global-setup.ts', 'stack/global-teardown.ts'],
    rules: { 'no-restricted-exports': 'off' },
  },
  {
    // k6 runs these itself, not Node: it has no types here, and it wants a default export.
    files: ['load/k6/*.js'],
    extends: [withoutTypes],
    languageOptions: { parserOptions: { projectService: false } },
    rules: { 'no-restricted-exports': 'off' },
  },
);
