import { describe, expect, it } from 'vitest';

import { ukrainianPhone } from './phone.js';

describe('ukrainianPhone', () => {
  it.each([
    ['050 123 45 67', '+380501234567'],
    ['0501234567', '+380501234567'],
    ['+38 (050) 123-45-67', '+380501234567'],
    ['+380501234567', '+380501234567'],
    ['380501234567', '+380501234567'],
    ['067 765 43 21', '+380677654321'],
  ])('turns %j into %j', (input, expected) => {
    expect(ukrainianPhone(input)).toBe(expected);
  });

  it.each(['+44 20 7946 0958', '+48 512 345 678', '12345', '050 123', 'call me', ''])(
    'refuses %j',
    (input) => {
      expect(ukrainianPhone(input)).toBeUndefined();
    },
  );

  // Every Ukrainian operator code in use (#232), checked against libphonenumber's metadata.
  it.each([
    ...['039', '050', '063', '066', '067', '068', '073', '075', '077', '089'],
    ...['091', '092', '093', '094', '095', '096', '097', '098', '099'],
  ])('accepts a mobile number with code %s', (code) => {
    expect(ukrainianPhone(`${code} 123 45 67`)).toBe(`+380${code.slice(1)}1234567`);
  });

  // Nova Poshta texts the recipient and the operator calls them: no landlines (#232, C1).
  it.each([
    ['a Kyiv landline', '044 234 56 78'],
    ['a Lviv landline', '032 123 45 67'],
    ['a toll-free number', '0800 500 335'],
  ])('refuses %s', (_kind, input) => {
    expect(ukrainianPhone(input)).toBeUndefined();
  });
});
