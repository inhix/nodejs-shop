import { describe, expect, it } from 'vitest';

import { cartErrorKey, sampleErrorKey } from './cart-error';

describe('cartErrorKey', () => {
  it.each([
    ['unavailable', 'unavailable'],
    ['database_busy', 'unavailable'],
    ['rate_limited', 'rateLimited'],
    ['insufficient_stock', 'insufficientStock'],
    ['cart_limit', 'cartLimit'],
    ['not_found', 'notFound'],
    ['invalid_quantity', 'invalidLength'],
    ['invalid_length', 'invalidLength'],
    ['validation_error', 'generic'],
    ['unknown_error', 'generic'],
  ])('%s → %s', (code, key) => {
    expect(cartErrorKey({ code })).toBe(key);
  });
});

describe('sampleErrorKey', () => {
  it.each([
    ['cart_limit', 'sampleLimit'],
    ['not_found', 'noSample'],
    ['insufficient_stock', 'noSample'],
    ['rate_limited', 'rateLimited'],
    ['unknown_error', 'generic'],
  ])('%s → %s', (code, key) => {
    expect(sampleErrorKey({ code })).toBe(key);
  });
});
