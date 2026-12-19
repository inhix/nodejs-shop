import { describe, expect, it } from 'vitest';

import { selectVariant } from './select-variant';

const soldOut = { id: 'a', inStock: false };
const small = { id: 'b', inStock: true };
const large = { id: 'c', inStock: true };

describe('selectVariant', () => {
  it('picks the variant named in ?variant=, in stock or not', () => {
    expect(selectVariant([soldOut, small, large], 'c')).toBe(large);
    expect(selectVariant([soldOut, small, large], 'a')).toBe(soldOut);
  });

  it('without ?variant=, picks the first variant in stock', () => {
    expect(selectVariant([soldOut, small, large], null)).toBe(small);
  });

  it('falls back the same way for an unknown variant ID', () => {
    expect(selectVariant([soldOut, small, large], 'removed')).toBe(small);
  });

  it('picks the first variant when none is in stock', () => {
    expect(selectVariant([soldOut, { id: 'd', inStock: false }], null)).toBe(soldOut);
  });

  it('refuses a product without variants, which the API never sends', () => {
    expect(() => selectVariant([], null)).toThrow(RangeError);
  });
});
