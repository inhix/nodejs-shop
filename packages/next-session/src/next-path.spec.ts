import { describe, expect, it } from 'vitest';

import { safeNextPath } from './next-path.js';

// The storefront's `account/next-path.spec.ts` covers the open-redirect cases with locales.
describe('safeNextPath', () => {
  const options = { formPages: new Set(['/login']) };

  it('keeps a path and query on this site', () => {
    expect(safeNextPath('/orders?status=paid', options)).toBe('/orders?status=paid');
  });

  it('refuses other hosts, the form pages and anything not a path', () => {
    for (const value of ['//evil.test', '/\\evil.test', 'https://evil.test/', '/login', 7]) {
      expect(safeNextPath(value, options)).toBeNull();
    }
  });

  it('refuses a path that would name another host once a locale prefix is dropped (#430 P1)', () => {
    const localized = { ...options, locales: ['uk', 'en'] };
    for (const value of [
      '/en//evil.test/x',
      '/en/en//evil.test/x',
      '/uk/en//evil.test/x',
      '/en/\\evil.test/x',
      '/en/.//evil.test/x',
    ]) {
      expect(safeNextPath(value, localized), value).toBeNull();
      expect(safeNextPath(value, options), value).toBeNull();
    }
    // Only the path: a query may hold an address.
    expect(safeNextPath('/en/catalog?q=//x', localized)).toBe('/catalog?q=//x');
  });

  it('keeps locale-looking segments when no locales are given', () => {
    expect(safeNextPath('/en/orders', options)).toBe('/en/orders');
    expect(safeNextPath('/en/orders', { ...options, locales: ['en'] })).toBe('/orders');
  });
});
