import { MAX_KOPIYKAS } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { formatMoney, moneyToDecimal } from './format-money.js';

// Intl separates groups, and the amount from the sign, with a no-break space (U+00A0).
const NBSP = String.fromCodePoint(0xa0);

function uah(amount: number) {
  return { amount, currency: 'UAH' };
}

describe('formatMoney', () => {
  it('formats kopiykas as hryvnias in Ukrainian', () => {
    expect(formatMoney(uah(12_550), 'uk')).toBe(`125,50${NBSP}₴`);
    expect(formatMoney(uah(5), 'uk')).toBe(`0,05${NBSP}₴`);
  });

  it('formats kopiykas as hryvnias in English', () => {
    expect(formatMoney(uah(12_550), 'en')).toBe('₴125.50');
    expect(formatMoney(uah(5), 'en')).toBe('₴0.05');
  });

  it('writes the same in Russian as in Ukrainian (#729)', () => {
    expect(formatMoney(uah(123_450), 'ru')).toBe(`1${NBSP}234,50${NBSP}₴`);
    expect(formatMoney(uah(123_450), 'uk')).toBe(`1${NBSP}234,50${NBSP}₴`);
  });

  it('formats zero', () => {
    expect(formatMoney(uah(0), 'uk')).toBe(`0,00${NBSP}₴`);
    expect(formatMoney(uah(0), 'en')).toBe('₴0.00');
  });

  it('formats the largest price the API stores, with grouping', () => {
    expect(formatMoney(uah(MAX_KOPIYKAS), 'uk')).toBe(`21${NBSP}474${NBSP}836,47${NBSP}₴`);
    expect(formatMoney(uah(MAX_KOPIYKAS), 'en')).toBe('₴21,474,836.47');
  });

  it('formats amounts beyond float precision exactly', () => {
    // 90 071 992 547 409.91 has more digits than a float keeps after the decimal point.
    expect(formatMoney(uah(Number.MAX_SAFE_INTEGER), 'en')).toBe('₴90,071,992,547,409.91');
  });

  it("uses the currency's own number of minor units", () => {
    expect(formatMoney({ amount: 500, currency: 'JPY' }, 'en')).toBe('¥500');
    expect(formatMoney({ amount: 1_250, currency: 'USD' }, 'uk')).toBe(`12,50${NBSP}$`);
  });

  it.each([12.5, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects %s, which is not an integer amount of minor units',
    (amount) => {
      expect(() => formatMoney(uah(amount), 'uk')).toThrow(RangeError);
    },
  );

  it('rejects an invalid currency code', () => {
    expect(() => formatMoney({ amount: 100, currency: 'hryvnia' }, 'uk')).toThrow(RangeError);
  });
});

describe('moneyToDecimal', () => {
  it('writes minor units as a decimal string without floats', () => {
    expect(moneyToDecimal(uah(12_550))).toBe('125.50');
    expect(moneyToDecimal(uah(5))).toBe('0.05');
    expect(moneyToDecimal(uah(Number.MAX_SAFE_INTEGER))).toBe('90071992547409.91');
    expect(moneyToDecimal({ amount: 500, currency: 'JPY' })).toBe('500');
  });

  it('rejects an amount that is not an integer', () => {
    expect(() => moneyToDecimal(uah(0.1))).toThrow(RangeError);
  });
});
