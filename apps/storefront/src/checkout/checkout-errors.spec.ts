import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import { checkoutError, checkoutFieldError } from './checkout-errors';

describe('checkoutError', () => {
  it.each([
    ['insufficient_stock', 'cartChanged', 'form'],
    ['cart_not_ready', 'cartChanged', 'form'],
    ['pickup_point_unavailable', 'pointUnavailable', 'delivery'],
    ['cod_not_available_at_locker', 'codAtLocker', 'delivery'],
    ['cod_not_available_for_samples', 'codForSamples', 'form'],
    ['too_many_samples', 'tooManySamples', 'form'],
    ['order_too_valuable_for_locker', 'tooValuableForLocker', 'delivery'],
    ['cod_unavailable', 'codUnavailable', 'form'],
    ['cod_limit', 'codLimit', 'form'],
    ['rate_limited', 'rateLimited', 'form'],
    ['order_limit', 'orderLimit', 'form'],
    ['too_many_unpaid_orders', 'tooManyUnpaid', 'form'],
    ['card_payments_unavailable', 'cardsOff', 'form'],
    ['price_changed', 'priceChanged', 'form'],
    ['provider_unavailable', 'providerUnavailable', 'form'],
    ['payment_window_closing', 'windowClosing', 'form'],
    ['unavailable', 'unavailable', 'form'],
    ['connection_lost', 'connectionLost', 'form'],
    ['discount_code_invalid', 'discountInvalid', 'discount'],
    ['discount_code_minimum', 'discountMinimum', 'discount'],
    ['discount_code_already_used', 'discountAlreadyUsed', 'discount'],
    ['discount_code_exhausted', 'discountExhausted', 'discount'],
    ['idempotency_key_reused', 'generic', 'form'],
    ['something_new', 'generic', 'form'],
  ])('%s → %s (%s)', (code, key, place) => {
    expect(checkoutError(code)).toEqual({ key, place });
  });
});

it('tells who meets the hourly order limit how long to wait at most and what else works', () => {
  expect(uk.Checkout.errors.orderLimit).toMatch(/не більше години.*підтвердженою поштою/);
  expect(en.Checkout.errors.orderLimit).toMatch(/an hour at most.*confirmed email/);
});

describe('checkoutFieldError', () => {
  it.each([
    ['lastName', 'cyrillic_required', 'cyrillic'],
    ['firstName', 'too_small', 'required'],
    ['paternalName', 'too_big', 'tooLong'],
    ['lastName', 'custom', 'characters'],
    ['email', 'invalid_format', 'email'],
    ['email', 'too_small', 'required'],
    ['phone', 'invalid_phone', 'phone'],
    ['phone', 'too_small', 'required'],
    ['pickupPointId', 'invalid_format', 'point'],
    ['payment', 'required', 'payment'],
  ])('%s %s → %s', (field, code, key) => {
    expect(checkoutFieldError(field, code)).toBe(key);
  });
});
