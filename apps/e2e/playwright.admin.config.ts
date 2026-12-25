import { defineConfig, devices } from '@playwright/test';

import storefront from './playwright.config.js';
import { ADMIN } from './stack/stack-config.js';

/**
 * The admin's tests (#542), `pnpm e2e:admin`: the storefront's settings, against a stack that has
 * the admin too. Both runs use the same ports, so one at a time.
 */
export default defineConfig({
  ...storefront,
  testDir: './tests/admin',
  testIgnore: [],
  globalSetup: './stack/admin-setup.ts',
  use: { ...storefront.use, baseURL: ADMIN },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, grepInvert: /@phone/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone/ },
  ],
});
