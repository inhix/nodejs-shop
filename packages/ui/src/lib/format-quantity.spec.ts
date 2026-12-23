import { describe, expect, it } from 'vitest';

import { formatLength, formatQuantity, perMetre } from './format-quantity.js';

describe('formatQuantity (ADR 0032)', () => {
  it('writes fabric in metres in each language and pieces as a count', () => {
    expect(formatQuantity('length', 13, 'uk')).toBe('1,3 м');
    expect(formatQuantity('length', 13, 'en')).toBe('1.3 m');
    expect(formatQuantity('length', 10, 'uk')).toBe('1 м');
    expect(formatQuantity('length', 1000, 'uk')).toBe(`100 м`);
    expect(formatQuantity('piece', 2, 'uk')).toBe('× 2');
  });

  it('writes a length and the per-metre unit', () => {
    expect(formatLength(5, 'uk')).toBe('0,5 м');
    expect(perMetre('uk')).toBe('/м');
    expect(perMetre('en')).toBe('/m');
  });
});
