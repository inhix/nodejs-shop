import { describe, expect, it } from 'vitest';

import { pricePerMetreInputSchema, variantInputSchema } from './admin-products.js';
import { MAX_LENGTH_QUANTITY, pricePerMetre, pricePerStep, quantityValue } from './measure.js';

describe('fabric prices (ADR 0032)', () => {
  it('converts a price per metre to the stored price per 10 cm and back, exactly', () => {
    expect(pricePerStep(24_550)).toBe(2455);
    expect(pricePerMetre(2455)).toBe(24_550);
  });

  it('refuses a price per metre that is not a multiple of 10 kopiykas', () => {
    expect(() => pricePerStep(24_537)).toThrow(RangeError);
    expect(pricePerMetreInputSchema.safeParse({ amount: 24_537, currency: 'UAH' }).success).toBe(
      false,
    );
    expect(pricePerMetreInputSchema.safeParse({ amount: 24_550, currency: 'UAH' }).success).toBe(
      true,
    );
  });
});

describe('quantityValue', () => {
  it('reads fabric in metres and pieces as they are', () => {
    expect(quantityValue('length', 13)).toEqual({ value: 1.3, unit: 'metre' });
    expect(quantityValue('length', MAX_LENGTH_QUANTITY)).toEqual({ value: 100, unit: 'metre' });
    expect(quantityValue('piece', 2)).toEqual({ value: 2, unit: 'piece' });
  });
});

describe('variantInputSchema', () => {
  const sku = 'LON-01';

  it('reads a variant without a measure as a piece, as before fabric', () => {
    expect(variantInputSchema.parse({ sku, price: { amount: 30_000, currency: 'UAH' } })).toEqual({
      measure: 'piece',
      sku,
      price: { amount: 30_000, currency: 'UAH' },
      attributes: {},
      colorFamilies: [],
      swatchHex: null,
    });
  });

  it('gives a fabric variant the default minimum (0.5 m) and step (10 cm)', () => {
    expect(
      variantInputSchema.parse({
        measure: 'length',
        sku,
        pricePerMetre: { amount: 24_550, currency: 'UAH' },
      }),
    ).toEqual({
      measure: 'length',
      sku,
      pricePerMetre: { amount: 24_550, currency: 'UAH' },
      minQuantity: 5,
      quantityStep: 1,
      attributes: {},
      colorFamilies: [],
      swatchHex: null,
    });
  });

  it.each([
    [
      'a fabric with a price per piece',
      { measure: 'length', sku, price: { amount: 1, currency: 'UAH' } },
    ],
    ['a piece with a price per metre', { sku, pricePerMetre: { amount: 100, currency: 'UAH' } }],
    [
      'a minimum longer than a line may be',
      {
        measure: 'length',
        sku,
        pricePerMetre: { amount: 100, currency: 'UAH' },
        minQuantity: 1001,
      },
    ],
  ])('refuses %s', (_name, input) => {
    expect(variantInputSchema.safeParse(input).success).toBe(false);
  });
});
