import type { ApiError } from '@shop/next-session/api-error';
import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';

/** The keys under `Cart.errors` in the messages. */
export type CartErrorKey =
  | 'unavailable'
  | 'rateLimited'
  | 'insufficientStock'
  | 'cartLimit'
  | 'notFound'
  | 'invalidLength'
  | 'sampleLimit'
  | 'noSample'
  | 'generic';

const KEYS: Readonly<Record<string, CartErrorKey>> = {
  [UNAVAILABLE_CODE]: 'unavailable',
  rate_limited: 'rateLimited',
  database_busy: 'unavailable',
  insufficient_stock: 'insufficientStock',
  cart_limit: 'cartLimit',
  not_found: 'notFound',
  // A fabric length off the variant's minimum or step (ADR 0032); the storefront checks first.
  invalid_quantity: 'invalidLength',
  invalid_length: 'invalidLength',
};

/** Which message a refused cart change shows; codes the customer cannot act on get the generic one. */
export function cartErrorKey(error: Pick<ApiError, 'code'>): CartErrorKey {
  return KEYS[error.code] ?? 'generic';
}

/** The same for adding a sample (ADR 0034), whose limits and reasons are its own. */
export function sampleErrorKey(error: Pick<ApiError, 'code'>): CartErrorKey {
  if (error.code === 'cart_limit') return 'sampleLimit';
  if (error.code === 'not_found' || error.code === 'insufficient_stock') return 'noSample';
  return cartErrorKey(error);
}
