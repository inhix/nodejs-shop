import { describe, expect, it } from 'vitest';

import { storefrontLink } from './storefront-link.js';

describe('storefrontLink', () => {
  const base = 'https://shop.example';

  it('leaves Ukrainian, the default, without a prefix', () => {
    expect(storefrontLink(base, 'uk', '/orders/0193')).toBe('https://shop.example/orders/0193');
  });

  it('puts English under /en', () => {
    expect(storefrontLink(base, 'en', '/orders/0193')).toBe('https://shop.example/en/orders/0193');
  });

  it('keeps the fragment after the prefixed path', () => {
    expect(storefrontLink(base, 'en', '/verify-email#token=abc')).toBe(
      'https://shop.example/en/verify-email#token=abc',
    );
  });

  it('keeps a base with a path of its own', () => {
    expect(storefrontLink('http://127.0.0.1:3001/shop', 'en', '/reset-password#token=x')).toBe(
      'http://127.0.0.1:3001/shop/en/reset-password#token=x',
    );
  });
});
