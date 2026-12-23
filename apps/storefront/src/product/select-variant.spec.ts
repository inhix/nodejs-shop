import { describe, expect, it } from 'vitest';

import { selectVariant, variantDimensions } from './select-variant';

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

describe('variantDimensions (#383)', () => {
  const v = (
    id: string,
    attributes: Record<string, string>,
    inStock = true,
    swatchHex: string | null = null,
  ) => ({
    id,
    attributes,
    inStock,
    swatchHex,
  });
  const blackS = v('black-s', { size: 'S', color: 'чорний' }, true, '#1f1f1f');
  const tees = [
    blackS,
    v('black-m', { size: 'M', color: 'чорний' }, false, '#1f1f1f'),
    v('white-s', { size: 'S', color: 'білий' }, true, '#ffffff'),
    v('white-l', { size: 'L', color: 'білий' }, true, '#ffffff'),
  ];

  it('lists each attribute with its values in order, the chosen one marked', () => {
    const dimensions = variantDimensions(tees, blackS);
    expect(dimensions.map((d) => [d.key, d.selectedValue, d.options.map((o) => o.value)])).toEqual([
      ['size', 'S', ['S', 'M', 'L']],
      ['color', 'чорний', ['чорний', 'білий']],
    ]);
  });

  it('keeps the other choices where such a variant exists, else opens the first with the value', () => {
    const [size, color] = variantDimensions(tees, blackS);
    // From black S: M keeps black; L exists only in white.
    expect(size?.options.map((o) => [o.value, o.variantId, o.inStock])).toEqual([
      ['S', 'black-s', true],
      ['M', 'black-m', false],
      ['L', 'white-l', true],
    ]);
    // White keeps S.
    expect(color?.options.map((o) => [o.value, o.variantId, o.swatchHex])).toEqual([
      ['чорний', 'black-s', '#1f1f1f'],
      ['білий', 'white-s', '#ffffff'],
    ]);
  });

  it('has no choices for a single variant', () => {
    expect(variantDimensions([blackS], blackS)).toEqual([]);
  });
});
