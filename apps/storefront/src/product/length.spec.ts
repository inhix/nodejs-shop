import { describe, expect, it } from 'vitest';

import { lengthText, nearestFittingLength, parseLength, quickLengths } from './length';

const linen = { measure: 'length', minQuantity: 5, quantityStep: 1 } as const;

describe('parseLength (#374)', () => {
  it.each([
    ['1,3', 13],
    ['1.3', 13],
    [' 2 ', 20],
    ['0,5', 5],
    ['100', 1000],
  ])('reads %s as %i steps of 10 cm', (text, steps) => {
    expect(parseLength(text)).toBe(steps);
  });

  it.each(['', '0', '1,35', 'abc', '-1', '1,3 м', '1000,0'])(
    'refuses %s without rounding',
    (text) => {
      expect(parseLength(text)).toBeNull();
    },
  );
});

describe('lengthText', () => {
  it('writes the field in the page language', () => {
    expect(lengthText(13, 'uk')).toBe('1,3');
    expect(lengthText(13, 'en')).toBe('1.3');
    expect(lengthText(13, 'ru')).toBe('1,3');
    expect(lengthText(20, 'uk')).toBe('2');
  });
});

describe('quickLengths', () => {
  it('offers 1, 2 and 5 m when they fit, and leaves out those that do not', () => {
    expect(quickLengths(linen)).toEqual([10, 20, 50]);
    // From 1.5 m in 50 cm steps: 1.5, 2, 2.5…; 1 m is too short, 5 m fits.
    expect(quickLengths({ measure: 'length', minQuantity: 15, quantityStep: 5 })).toEqual([20, 50]);
  });
});

describe('nearestFittingLength', () => {
  it('offers the first length at or above what was wanted that the fabric is cut to', () => {
    expect(nearestFittingLength({ ...linen, minQuantity: 10 }, 6)).toBe(10);
    expect(nearestFittingLength({ measure: 'length', minQuantity: 5, quantityStep: 2 }, 10)).toBe(
      11,
    );
    expect(nearestFittingLength(linen, 13)).toBe(13);
  });

  it('offers nothing past the 100 m limit', () => {
    expect(
      nearestFittingLength({ measure: 'length', minQuantity: 5, quantityStep: 10 }, 1000),
    ).toBeNull();
  });
});
