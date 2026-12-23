import { describe, expect, it } from 'vitest';

import { nationalPhone, repeatsCode } from './national-phone';

describe('nationalPhone', () => {
  it.each([
    '+380501234567',
    '380501234567',
    '+38 (050) 123-45-67',
    '050 123 45 67',
    '0501234567',
    '501234567',
    ' 50 123 45 67 ',
    '+380 050 123 45 67',
  ])('shows %j as 50 123 45 67', (value) => {
    expect(nationalPhone(value)).toBe('50 123 45 67');
  });

  it.each([
    ['', ''],
    // Not whole yet.
    ['050 12', '5012'],
    ['+380', ''],
    // Another country, and text: kept for the API to refuse.
    ['+48 512 345 678', '+48 512 345 678'],
    ['call me', 'call me'],
  ])('shows %j as %j', (value, shown) => {
    expect(nationalPhone(value)).toBe(shown);
  });

  it('keeps a number that only starts with the digits of the code', () => {
    expect(nationalPhone('380 123 456')).toBe('38 012 34 56');
  });
});

describe('repeatsCode', () => {
  it.each(['+380501234567', '380501234567', '0501234567', '+38 (050) 123-45-67'])(
    'is true for the whole number %j',
    (value) => {
      expect(repeatsCode(value)).toBe(true);
    },
  );

  it.each(['050 123 45 6', '+380', '50 123 45 67', '501234567', '+48 512 345 678', ''])(
    'is false for %j',
    (value) => {
      expect(repeatsCode(value)).toBe(false);
    },
  );
});
