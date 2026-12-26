import { describe, expect, it } from 'vitest';

import { parseConfig } from '../config/config.js';
import { fiscalSettings } from './fiscalization.module.js';

describe('fiscalSettings', () => {
  const config = parseConfig({
    DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
    REDIS_URL: 'redis://127.0.0.1:1',
    S3_BUCKET: 'shop-media',
    S3_REGION: 'eu-central-1',
    ASSETS_BASE_URL: 'https://media.example.ua',
  });

  it.each([
    ['production', 'production', false],
    ['production', 'staging', true],
    ['test', 'production', true],
    ['development', 'production', true],
  ] as const)(
    'with NODE_ENV=%s and SHOP_ENV=%s, a test register is required: %s',
    (NODE_ENV, SHOP_ENV, expected) => {
      expect(fiscalSettings({ ...config, NODE_ENV, SHOP_ENV }).requireTestRegister).toBe(expected);
    },
  );
});
