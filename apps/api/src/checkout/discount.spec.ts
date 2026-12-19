import { describe, expect, it } from 'vitest';

import { discountAmount } from './discount.js';

describe('discount amounts (ADR 0026)', () => {
  it('rounds a percent down to the kopiyka', () => {
    expect(discountAmount({ kind: 'percent', value: 10 }, 12_345)).toBe(1_234);
    expect(discountAmount({ kind: 'percent', value: 15 }, 99_999)).toBe(14_999);
    expect(discountAmount({ kind: 'percent', value: 1 }, 99)).toBe(0);
  });

  it('takes a fixed amount off, capped so the order still costs 1 UAH', () => {
    expect(discountAmount({ kind: 'fixed', value: 20_000 }, 100_000)).toBe(20_000);
    expect(discountAmount({ kind: 'fixed', value: 20_000 }, 15_000)).toBe(14_900);
    expect(discountAmount({ kind: 'fixed', value: 500 }, 100)).toBe(0);
  });

  it('never makes a 100 % code free', () => {
    expect(discountAmount({ kind: 'percent', value: 100 }, 50_000)).toBe(49_900);
  });
});
