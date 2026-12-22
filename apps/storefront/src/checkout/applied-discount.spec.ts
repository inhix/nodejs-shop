import { describe, expect, it } from 'vitest';

import { appliedDiscount } from './applied-discount';

const money = (amount: number) => ({ amount, currency: 'UAH' });
const check = {
  at: 100,
  applied: {
    code: 'SUMMER10',
    subtotal: money(50_000),
    discount: money(5_000),
    total: money(45_000),
  },
};
const noOrder = { at: 0 };

describe('appliedDiscount', () => {
  it('takes the last check that applied', () => {
    expect(appliedDiscount(check, 0, noOrder)).toEqual({ code: 'SUMMER10', total: money(45_000) });
  });

  it('has none without a check that applied, or after removing it', () => {
    expect(appliedDiscount({ at: 100, error: 'discount_code_invalid' }, 0, noOrder)).toBeNull();
    expect(appliedDiscount(check, 150, noOrder)).toBeNull();
  });

  it('comes back when a code is applied again after removing one', () => {
    expect(appliedDiscount({ ...check, at: 200 }, 150, noOrder)).not.toBeNull();
  });

  it('is dropped when placing the order since refused the code', () => {
    expect(appliedDiscount(check, 0, { at: 150, formError: 'discount_code_exhausted' })).toBeNull();
  });

  it('keeps an older refusal from dropping a code applied after it', () => {
    expect(
      appliedDiscount({ ...check, at: 200 }, 0, { at: 150, formError: 'discount_code_exhausted' }),
    ).not.toBeNull();
  });

  it('keeps the code at the new total after a price change', () => {
    expect(
      appliedDiscount(check, 0, { at: 150, formError: 'price_changed', newTotal: money(48_600) }),
    ).toEqual({ code: 'SUMMER10', total: money(48_600) });
  });

  it('keeps it unchanged after another refusal', () => {
    expect(appliedDiscount(check, 0, { at: 150, formError: 'cod_limit' })).toEqual({
      code: 'SUMMER10',
      total: money(45_000),
    });
  });
});
