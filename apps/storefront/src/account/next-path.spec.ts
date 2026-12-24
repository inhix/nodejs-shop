import { describe, expect, it } from 'vitest';

import { safeNextPath } from './next-path';

describe('safeNextPath', () => {
  it.each([
    ['/cart', '/cart'],
    ['/product/kedy?variant=0193', '/product/kedy?variant=0193'],
    ['/', '/'],
    ['/account', '/account'],
  ])('keeps a path on this site: %s', (value, expected) => {
    expect(safeNextPath(value)).toBe(expected);
  });

  it('drops a locale prefix, which the redirect adds for the page language', () => {
    expect(safeNextPath('/en/cart')).toBe('/cart');
    expect(safeNextPath('/uk/cart')).toBe('/cart');
    expect(safeNextPath('/en')).toBe('/');
    expect(safeNextPath('/english-shoes')).toBe('/english-shoes');
  });

  it('drops the fragment', () => {
    expect(safeNextPath('/cart#top')).toBe('/cart');
  });

  it.each([
    ['another site', 'https://evil.example/cart'],
    ['a protocol-relative URL', '//evil.example/cart'],
    ['a backslash host', '/\\evil.example'],
    ['a host behind a locale prefix', '/en//evil.example/x'],
    ['a host behind two locale prefixes', '/en/en//evil.example/x'],
    ['a tab hiding //', '/\t/evil.example'],
    ['a newline', '/cart\n'],
    ['a scheme', 'javascript:alert(1)'],
    ['a relative path', 'cart'],
    ['an empty value', ''],
    ['the sign-in page', '/login'],
    ['the English register page', '/en/register'],
    ['a very long value', `/${'a'.repeat(600)}`],
    ['no value', null],
  ])('refuses %s', (_case, value) => {
    expect(safeNextPath(value)).toBeNull();
  });
});
