import { describe, expect, it } from 'vitest';

import { ConfigValidationError, mediaOrigin, parseConfig } from './config';

const valid = {
  API_URL: 'http://127.0.0.1:3000',
  ASSETS_BASE_URL: 'http://127.0.0.1:8333/shop-media',
  STOREFRONT_URL: 'https://shop.example.com',
};

// #340: what an indexable (live) shop must have.
const seller = {
  ASSETS_BASE_URL: 'https://media.example.com',
  SELLER_NAME: 'ФОП Іваненко Іван Іванович',
  SELLER_TAX_ID: '1234567890',
  SELLER_ADDRESS: 'м. Київ, вул. Тестова, 1',
  SELLER_PHONE: '+380671234567',
  SELLER_EMAIL: 'shop@example.com',
  SELLER_HOURS: 'Пн–Пт 9:00–18:00',
};

describe('parseConfig', () => {
  it('accepts http(s) API_URL and ASSETS_BASE_URL', () => {
    expect(parseConfig(valid)).toEqual({
      ...valid,
      PAYMENT_FORM_ORIGINS: ['https://www.liqpay.ua'],
      STOREFRONT_INDEXABLE: false,
    });
  });

  // #676: Umami needs both; half of them is a mistake, not "off".
  it('takes both analytics settings or neither', () => {
    const ANALYTICS_SITE_ID = '0193b6d0-0000-4000-8000-000000000001';
    expect(
      parseConfig({ ...valid, ANALYTICS_URL: 'http://umami:3000/', ANALYTICS_SITE_ID }),
    ).toMatchObject({ ANALYTICS_URL: 'http://umami:3000', ANALYTICS_SITE_ID });
    expect(
      parseConfig({ ...valid, ANALYTICS_URL: '', ANALYTICS_SITE_ID: '' }).ANALYTICS_URL,
    ).toBeUndefined();
    expect(() => parseConfig({ ...valid, ANALYTICS_URL: 'http://umami:3000' })).toThrow(
      'ANALYTICS_SITE_ID',
    );
    expect(() => parseConfig({ ...valid, ANALYTICS_SITE_ID })).toThrow('ANALYTICS_URL');
  });

  // #338: absolute addresses for canonical tags, the sitemap and robots.txt.
  it('keeps STOREFRONT_URL as an origin, and refuses one with a path', () => {
    expect(
      parseConfig({ ...valid, STOREFRONT_URL: 'https://shop.example.com/' }).STOREFRONT_URL,
    ).toBe('https://shop.example.com');
    expect(() => parseConfig({ ...valid, STOREFRONT_URL: 'https://shop.example.com/uk' })).toThrow(
      'STOREFRONT_URL',
    );
  });

  it('is indexable only when STOREFRONT_INDEXABLE is exactly true', () => {
    expect(
      parseConfig({ ...valid, ...seller, STOREFRONT_INDEXABLE: 'true' }).STOREFRONT_INDEXABLE,
    ).toBe(true);
    expect(parseConfig({ ...valid, STOREFRONT_INDEXABLE: 'false' }).STOREFRONT_INDEXABLE).toBe(
      false,
    );
    expect(() => parseConfig({ ...valid, STOREFRONT_INDEXABLE: 'yes' })).toThrow(
      'STOREFRONT_INDEXABLE',
    );
  });

  // #328: where a payment form may be posted (LiqPay's checkout).
  it('allows the listed payment form origins, LiqPay by default', () => {
    expect(
      parseConfig({
        ...valid,
        PAYMENT_FORM_ORIGINS: 'https://www.liqpay.ua, http://127.0.0.1:3009',
      }).PAYMENT_FORM_ORIGINS,
    ).toEqual(['https://www.liqpay.ua', 'http://127.0.0.1:3009']);
  });

  it.each([
    ['a path', 'https://www.liqpay.ua/api/3/checkout'],
    ['another scheme', 'javascript:alert(1)'],
    ['a wildcard', 'https://*.liqpay.ua'],
    ['a trailing slash', 'https://www.liqpay.ua/'],
  ])('refuses %s in PAYMENT_FORM_ORIGINS', (_case, value) => {
    expect(() => parseConfig({ ...valid, PAYMENT_FORM_ORIGINS: value })).toThrow(
      'PAYMENT_FORM_ORIGINS',
    );
  });

  it.each(['API_URL', 'ASSETS_BASE_URL', 'STOREFRONT_URL'])('requires %s, naming it', (name) => {
    expect(() => parseConfig({ ...valid, [name]: undefined })).toThrow(name);
  });

  it.each(['API_URL', 'ASSETS_BASE_URL'])(
    'rejects other schemes in %s without echoing the value',
    (name) => {
      try {
        parseConfig({ ...valid, [name]: 'ftp://secret-host.internal' });
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigValidationError);
        expect(String(error)).toContain(name);
        expect(String(error)).not.toContain('secret-host');
      }
    },
  );
});

describe('seller details (#340)', () => {
  it('are optional while the shop is not indexable; empty counts as unset', () => {
    const config = parseConfig({ ...valid, SELLER_NAME: '  ', SELLER_EMAIL: '' });
    expect(config.SELLER_NAME).toBeUndefined();
    expect(config.SELLER_EMAIL).toBeUndefined();
  });

  it('are kept trimmed', () => {
    expect(parseConfig({ ...valid, SELLER_PHONE: ' +380671234567 ' }).SELLER_PHONE).toBe(
      '+380671234567',
    );
  });

  it('needs photos over https once the shop is indexable', () => {
    const live = { ...valid, ...seller, STOREFRONT_INDEXABLE: 'true' };
    expect(() => parseConfig({ ...live, ASSETS_BASE_URL: valid.ASSETS_BASE_URL })).toThrow(
      'ASSETS_BASE_URL',
    );
  });

  it.each(Object.keys(seller))('%s is required once the shop is indexable', (name) => {
    expect(() =>
      parseConfig({ ...valid, ...seller, [name]: undefined, STOREFRONT_INDEXABLE: 'true' }),
    ).toThrow(name);
  });

  it('refuses a malformed SELLER_EMAIL', () => {
    expect(() => parseConfig({ ...valid, SELLER_EMAIL: 'not-an-email' })).toThrow('SELLER_EMAIL');
  });
});

describe('mediaOrigin', () => {
  it.each([
    ['http://127.0.0.1:8333/shop-media', 'http://127.0.0.1:8333'],
    ['https://media.example.com', 'https://media.example.com'],
    ['https://d111.cloudfront.net/images/', 'https://d111.cloudfront.net'],
  ])('takes the origin of %s, never its path', (url, origin) => {
    expect(mediaOrigin({ ASSETS_BASE_URL: url })).toBe(origin);
  });
});

// #666: the shop's own name and description, which no committed file knows.
describe('the shop’s name and description', () => {
  it('are optional, kept trimmed, and empty counts as unset', () => {
    const config = parseConfig({
      ...valid,
      SHOP_NAME_UK: ' Сім’я й {льон} ',
      SHOP_NAME_EN: '',
      SHOP_DESCRIPTION_UK: ' Льон на метри. ',
    });
    expect(config.SHOP_NAME_UK).toBe('Сім’я й {льон}');
    expect(config.SHOP_NAME_EN).toBeUndefined();
    expect(config.SHOP_DESCRIPTION_UK).toBe('Льон на метри.');
    expect(config.SHOP_DESCRIPTION_EN).toBeUndefined();
  });

  it('refuses a translated name alone, a name of several lines and one too long', () => {
    expect(() => parseConfig({ ...valid, SHOP_NAME_EN: 'Linen' })).toThrow('SHOP_NAME_UK');
    expect(() => parseConfig({ ...valid, SHOP_NAME_RU: 'Лён' })).toThrow('SHOP_NAME_UK');
    expect(() => parseConfig({ ...valid, SHOP_NAME_UK: 'Льон\nі шовк' })).toThrow('SHOP_NAME_UK');
    expect(() => parseConfig({ ...valid, SHOP_NAME_UK: 'Л'.repeat(41) })).toThrow('SHOP_NAME_UK');
  });
});

// #666: a relative path would depend on where the server was started.
it('takes SHOP_FILES_DIR as an absolute path only', () => {
  expect(parseConfig({ ...valid, SHOP_FILES_DIR: '/srv/shop' }).SHOP_FILES_DIR).toBe('/srv/shop');
  expect(parseConfig({ ...valid, SHOP_FILES_DIR: '' }).SHOP_FILES_DIR).toBeUndefined();
  expect(() => parseConfig({ ...valid, SHOP_FILES_DIR: 'shop' })).toThrow('SHOP_FILES_DIR');
});
