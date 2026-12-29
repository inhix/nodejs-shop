import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';

/** The keys under `Checkout.errors` in the messages. */
export type CheckoutErrorKey =
  | 'cartChanged'
  | 'pointUnavailable'
  | 'codAtLocker'
  | 'tooValuableForLocker'
  | 'codForSamples'
  | 'tooManySamples'
  | 'codLimit'
  | 'codUnavailable'
  | 'tooManyUnpaid'
  | 'cardsOff'
  | 'priceChanged'
  | 'orderTooLarge'
  | 'providerUnavailable'
  | 'paymentInProgress'
  | 'notPayable'
  | 'windowClosing'
  | 'tooManyAttempts'
  | 'rateLimited'
  | 'orderLimit'
  | 'unavailable'
  | 'connectionLost'
  | 'discountInvalid'
  | 'discountExpired'
  | 'discountMinimum'
  | 'discountExhausted'
  | 'discountAlreadyUsed'
  | 'discountNotApplicable'
  | 'generic';

/** Where a refusal is shown: by the delivery choice, by the discount code, or above the button. */
export type CheckoutErrorPlace = 'delivery' | 'discount' | 'form';

const ERRORS: Readonly<Record<string, readonly [CheckoutErrorKey, CheckoutErrorPlace]>> = {
  cart_empty: ['cartChanged', 'form'],
  cart_not_ready: ['cartChanged', 'form'],
  insufficient_stock: ['cartChanged', 'form'],
  zero_total: ['cartChanged', 'form'],
  pickup_point_unavailable: ['pointUnavailable', 'delivery'],
  cod_not_available_at_locker: ['codAtLocker', 'delivery'],
  order_too_valuable_for_locker: ['tooValuableForLocker', 'delivery'],
  cod_not_available_for_samples: ['codForSamples', 'form'],
  too_many_samples: ['tooManySamples', 'form'],
  cod_limit: ['codLimit', 'form'],
  cod_unavailable: ['codUnavailable', 'form'],
  too_many_unpaid_orders: ['tooManyUnpaid', 'form'],
  card_payments_unavailable: ['cardsOff', 'form'],
  provider_not_enabled: ['cardsOff', 'form'],
  price_changed: ['priceChanged', 'form'],
  order_too_large: ['orderTooLarge', 'form'],
  provider_unavailable: ['providerUnavailable', 'form'],
  payment_in_progress: ['paymentInProgress', 'form'],
  order_not_payable: ['notPayable', 'form'],
  attempt_retired: ['notPayable', 'form'],
  payment_window_closing: ['windowClosing', 'form'],
  too_many_attempts: ['tooManyAttempts', 'form'],
  rate_limited: ['rateLimited', 'form'],
  order_limit: ['orderLimit', 'form'],
  discount_code_invalid: ['discountInvalid', 'discount'],
  discount_code_expired: ['discountExpired', 'discount'],
  discount_code_minimum: ['discountMinimum', 'discount'],
  discount_code_exhausted: ['discountExhausted', 'discount'],
  discount_code_already_used: ['discountAlreadyUsed', 'discount'],
  discount_code_not_applicable: ['discountNotApplicable', 'discount'],
  database_busy: ['unavailable', 'form'],
  [UNAVAILABLE_CODE]: ['unavailable', 'form'],
  connection_lost: ['connectionLost', 'form'],
};

/**
 * Which message a refused checkout or payment shows, and where (#328). Codes the customer can
 * do nothing about get the generic "try again"; `idempotency_key_reused` among them, as the next
 * try has a new key anyway.
 */
export function checkoutError(code: string): { key: CheckoutErrorKey; place: CheckoutErrorPlace } {
  const [key, place] = ERRORS[code] ?? ['generic', 'form'];
  return { key, place };
}

/** The keys under `Checkout.fieldErrors`. */
export type CheckoutFieldErrorKey =
  'required' | 'cyrillic' | 'tooLong' | 'characters' | 'email' | 'phone' | 'point' | 'payment';

/** The message for a field's code (the contract's or the API's), by field. */
export function checkoutFieldError(field: string, code: string): CheckoutFieldErrorKey {
  if (field === 'pickupPointId') return 'point';
  if (field === 'payment') return 'payment';
  if (code === 'cyrillic_required') return 'cyrillic';
  if (code === 'invalid_phone' || field === 'phone')
    return code === 'too_small' ? 'required' : 'phone';
  if (field === 'email') return code === 'too_small' ? 'required' : 'email';
  if (code === 'too_small') return 'required';
  if (code === 'too_big') return 'tooLong';
  if (code === 'custom') return 'characters';
  return 'required';
}
