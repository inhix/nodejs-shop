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
});
