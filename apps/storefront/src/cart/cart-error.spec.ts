import { describe, expect, it } from 'vitest';

import { cartErrorKey } from './cart-error';

describe('cartErrorKey', () => {
  it.each([
    ['unavailable', 'unavailable'],
    ['database_busy', 'unavailable'],
    ['rate_limited', 'rateLimited'],
    ['insufficient_stock', 'insufficientStock'],
    ['cart_limit', 'cartLimit'],
    ['not_found', 'notFound'],
    ['validation_error', 'generic'],
    ['unknown_error', 'generic'],
  ])('%s → %s', (code, key) => {
    expect(cartErrorKey({ code })).toBe(key);
  });
});
