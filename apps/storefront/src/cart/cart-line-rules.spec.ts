import { MAX_CART_LINE_QUANTITY } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { lineRules } from './cart-line-rules';

describe('lineRules', () => {
  it('lets an orderable line go down to 1 and up to the limit, with no notice', () => {
    expect(lineRules({ quantity: 1, status: 'ok' })).toEqual({
      canDecrease: false,
      canIncrease: true,
      removeOnly: false,
      notice: null,
    });
    expect(lineRules({ quantity: 2, status: 'ok' }).canDecrease).toBe(true);
    expect(lineRules({ quantity: MAX_CART_LINE_QUANTITY, status: 'ok' }).canIncrease).toBe(false);
  });

  it('asks to lower a line with fewer available, and offers only lowering', () => {
    expect(lineRules({ quantity: 3, status: 'insufficient_stock' })).toEqual({
      canDecrease: true,
      canIncrease: false,
      removeOnly: false,
      notice: 'insufficientStock',
    });
  });

  it('offers only removal for a line no longer on sale', () => {
    expect(lineRules({ quantity: 2, status: 'unavailable' })).toEqual({
      canDecrease: false,
      canIncrease: false,
      removeOnly: true,
      notice: 'unavailable',
    });
  });
});
