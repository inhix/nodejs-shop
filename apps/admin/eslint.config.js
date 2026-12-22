import { createNextConfig } from '@shop/config-eslint';

export default [
  ...createNextConfig(import.meta.dirname),
  // next-intl's plugin loads the request config through its default export.
  { files: ['src/i18n/request.ts'], rules: { 'no-restricted-exports': 'off' } },
];
