import { describe, expect, it } from 'vitest';

import { appliedDiscount, discountAfterRefusal, refusedDiscount } from './applied-discount';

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
const sent = { code: 'SUMMER10', total: money(45_000) };
const dropped = { code: 'SUMMER10', total: null };

describe('appliedDiscount', () => {
  it('takes the last check that applied', () => {
    expect(appliedDiscount(check, null, noOrder)).toEqual(sent);
    expect(appliedDiscount({ at: 100, error: 'discount_code_invalid' }, null, noOrder)).toBeNull();
  });

  it('has none once that check was removed, whatever the order says after (#430 P10)', () => {
    expect(appliedDiscount(check, check.at, noOrder)).toBeNull();
    expect(appliedDiscount(check, check.at, { at: 150, discount: sent })).toBeNull();
  });

  it('comes back when a code is applied again after removing one', () => {
    expect(appliedDiscount({ ...check, at: 200 }, check.at, noOrder)).toEqual(sent);
  });

  it('follows what the last refused order left of it', () => {
    expect(appliedDiscount(check, null, { at: 150, discount: dropped })).toBeNull();
    const repriced = { code: 'SUMMER10', total: money(48_600) };
    expect(appliedDiscount(check, null, { at: 150, discount: repriced })).toEqual(repriced);
  });

  it('keeps an older refusal from changing a code applied after it', () => {
    const again = { ...check, at: 200 };
    expect(appliedDiscount(again, null, { at: 150, discount: dropped })).toEqual(sent);
  });

  it('stays when the refused order was sent without it', () => {
    expect(appliedDiscount(check, null, { at: 150 })).toEqual(sent);
    const other = { code: 'OLD', total: null };
    expect(appliedDiscount(check, null, { at: 150, discount: other })).toEqual(sent);
  });
});

describe('discountAfterRefusal', () => {
  it('drops a refused code, takes the new total, and otherwise keeps what was sent', () => {
    expect(discountAfterRefusal(sent, undefined, 'discount_code_expired')).toEqual(dropped);
    expect(discountAfterRefusal(sent, undefined, 'price_changed', money(48_600))).toEqual({
      code: 'SUMMER10',
      total: money(48_600),
    });
    expect(discountAfterRefusal(sent, dropped, 'cod_limit')).toEqual(sent);
  });

  it('keeps the earlier answer when the order was sent without a code', () => {
    expect(discountAfterRefusal(undefined, dropped, 'price_changed', money(1))).toEqual(dropped);
    expect(discountAfterRefusal(undefined, undefined, 'cod_limit')).toBeUndefined();
  });
});

describe('refusedDiscount', () => {
  const refusedCheck = {
    at: 100,
    error: 'discount_code_minimum',
    refusedCode: 'SUMER10',
    minOrder: money(100_000),
  };

  it('gives the refused code back to its field, with the reason (#430 P11)', () => {
    expect(refusedDiscount(refusedCheck, noOrder)).toEqual({
      code: 'SUMER10',
      error: 'discount_code_minimum',
      minOrder: money(100_000),
    });
    expect(
      refusedDiscount(check, { at: 150, formError: 'discount_code_exhausted', discount: dropped }),
    ).toEqual({ code: 'SUMMER10', error: 'discount_code_exhausted' });
  });

  it('shows the newer of two refusals', () => {
    const order = { at: 50, formError: 'discount_code_exhausted', discount: dropped };
    expect(refusedDiscount(refusedCheck, order)?.code).toBe('SUMER10');
  });

  it('has none for a code that applied or an order refused for another reason', () => {
    expect(refusedDiscount(check, noOrder)).toBeNull();
    expect(refusedDiscount(check, { at: 150, formError: 'cod_limit', discount: sent })).toBeNull();
  });
});
