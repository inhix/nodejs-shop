import { expect, it } from 'vitest';

import { linkHref } from './link-href';

it.each([
  [' /catalog/lon ', '/catalog/lon'],
  ['https://shop.example/a?b=1', 'https://shop.example/a?b=1'],
  ['shop.example/lon', 'https://shop.example/lon'],
  ['www.shop.example', 'https://www.shop.example'],
  ['a@shop.example', 'mailto:a@shop.example'],
  ['tel:+380501234567', 'tel:+380501234567'],
])('links %j to %j', (typed, href) => {
  expect(linkHref(typed)).toBe(href);
});

it.each(['', 'льон', 'два слова.ua', 'javascript:alert(1)', 'data:text/html,x', '//other.example'])(
  'refuses %j',
  (typed) => {
    expect(linkHref(typed)).toBeUndefined();
  },
);
