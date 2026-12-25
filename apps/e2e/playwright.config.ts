import { defineConfig, devices } from '@playwright/test';

import { STOREFRONT } from './stack/stack-config.js';

/**
 * Smoke tests and accessibility checks of the storefront (#342), against a stack the global
 * setup starts with fresh data. One worker: the tests share it and its per-IP limits.
 */
export default defineConfig({
  testDir: './tests',
  // The admin's have their own stack: playwright.admin.config.ts.
  testIgnore: 'admin/**',
  globalSetup: './stack/global-setup.ts',
  globalTeardown: './stack/global-teardown.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI === undefined ? 0 : 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI === undefined ? [['list']] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: STOREFRONT,
    locale: 'uk-UA',
    // A step that cannot happen fails on its own, with its reason, not as the test's timeout.
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // Most customers order from a phone: the cash-on-delivery order again on a small screen.
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone/ },
  ],
});
