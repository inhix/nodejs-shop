import { expect, it } from 'vitest';

import { kopiykasOf } from './kopiykas';

it.each([
  ['300', 30_000],
  ['250,5', 25_050],
  ['250.05', 25_005],
  ['1 250,50', 125_050],
  ['1\u00a0250', 125_000],
  ['0,29', 29],
])('reads %s', (typed, amount) => {
  expect(kopiykasOf(typed)).toBe(amount);
});

it.each(['', '-5', '1,234', '1e3', '12,', ',5', '300 грн', '1234567890'])(
  'refuses "%s"',
  (typed) => {
    expect(kopiykasOf(typed)).toBeNull();
  },
);
