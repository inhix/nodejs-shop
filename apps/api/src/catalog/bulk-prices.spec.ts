import type { BulkPriceChange } from '@shop/contracts';
import { MAX_KOPIYKAS } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { changedPrice } from './bulk-prices.js';

const percent = (basisPoints: number): BulkPriceChange => ({ how: 'percent', basisPoints });
const amount = (kopiykas: number): BulkPriceChange => ({ how: 'amount', amount: kopiykas });

describe('changedPrice', () => {
  it.each([
    // 262.90 becomes 263.
    [23_900, percent(1_000), 26_300],
    // 215.10 becomes 215.
    [23_900, percent(-1_000), 21_500],
    // 107.50: exactly half goes up.
    [10_000, percent(750), 10_800],
    // 107.49 goes down.
    [10_000, percent(749), 10_700],
    [23_950, amount(1_000), 25_000],
    [23_940, amount(1_000), 24_900],
    [23_900, amount(-3_900), 20_000],
    // Never worked out, so never rounded.
    [23_900, { how: 'fixed', amount: 19_990 } as const, 19_990],
  ])('turns %i with %j into %i', (current, change, expected) => {
    expect(changedPrice(current, change)).toBe(expected);
  });

  it('refuses a price of nothing or less, also when only rounding makes it so', () => {
    expect(changedPrice(5_000, amount(-5_000))).toBe('price_too_low');
    expect(changedPrice(5_000, amount(-9_000))).toBe('price_too_low');
    expect(changedPrice(5_000, amount(-4_951))).toBe('price_too_low');
    expect(changedPrice(5_000, amount(-4_950))).toBe(100);
    expect(changedPrice(0, percent(1_000))).toBe('price_too_low');
  });

  it('refuses a price the database cannot hold', () => {
    expect(changedPrice(MAX_KOPIYKAS, percent(1))).toBe('price_too_high');
    expect(changedPrice(MAX_KOPIYKAS, percent(100_000))).toBe('price_too_high');
  });
});
