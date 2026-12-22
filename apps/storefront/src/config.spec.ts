import { describe, expect, it } from 'vitest';

import { ConfigValidationError, mediaOrigin, parseConfig } from './config';

const valid = {
  API_URL: 'http://127.0.0.1:3000',
  ASSETS_BASE_URL: 'http://127.0.0.1:8333/shop-media',
  STOREFRONT_URL: 'https://shop.example.com',
};

describe('parseConfig', () => {
  it('accepts http(s) API_URL and ASSETS_BASE_URL', () => {
    expect(parseConfig(valid)).toEqual({
      ...valid,
      PAYMENT_FORM_ORIGINS: ['https://www.liqpay.ua'],
      STOREFRONT_INDEXABLE: false,
    });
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
    expect(parseConfig({ ...valid, STOREFRONT_INDEXABLE: 'true' }).STOREFRONT_INDEXABLE).toBe(true);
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

describe('mediaOrigin', () => {
  it.each([
    ['http://127.0.0.1:8333/shop-media', 'http://127.0.0.1:8333'],
    ['https://media.example.com', 'https://media.example.com'],
    ['https://d111.cloudfront.net/images/', 'https://d111.cloudfront.net'],
  ])('takes the origin of %s, never its path', (url, origin) => {
    expect(mediaOrigin({ ASSETS_BASE_URL: url })).toBe(origin);
  });
});
