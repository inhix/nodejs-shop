import { describe, expect, it } from 'vitest';

import { shopPath } from './shop-path.js';

const SHOP = 'https://shop.example';

describe('a page of the shop as it was typed (#735)', () => {
  it.each([
    ['/delivery-payment', '/delivery-payment'],
    ['https://shop.example/en/catalog/tkanyny?color=blue#top', '/catalog/tkanyny?color=blue#top'],
    ['https://shop.example', '/'],
    ['https://shop.example/ru', '/'],
    ['/english-wool', '/english-wool'],
  ])('%s is %s', (typed, path) => {
    expect(shopPath(typed, SHOP)).toBe(path);
  });

  it.each([
    'https://other.example/delivery-payment',
    'https://shop.example.other.example/',
    'https://shop.example@other.example/',
    '//other.example/page',
    '/\\other.example',
    'https://shop.example//other.example',
    '/en//other.example',
    'javascript:alert(1)',
    'delivery-payment',
    'other.example/page',
  ])('refuses %s', (typed) => {
    expect(shopPath(typed, SHOP)).toBeUndefined();
  });

  it('takes only paths while the address of the shop is not set', () => {
    expect(shopPath('/returns', undefined)).toBe('/returns');
    expect(shopPath('https://shop.example/returns', undefined)).toBeUndefined();
  });
});
