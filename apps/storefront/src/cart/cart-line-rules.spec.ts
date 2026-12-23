import { MAX_CART_LINE_QUANTITY, MAX_LENGTH_QUANTITY } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { lineRules } from './cart-line-rules';

const piece = { kind: 'product', measure: 'piece', minQuantity: 1, quantityStep: 1 } as const;
const linen = { kind: 'product', measure: 'length', minQuantity: 5, quantityStep: 1 } as const;

describe('lineRules', () => {
  it('lets an orderable line go down to 1 and up to the limit, with no notice', () => {
    expect(lineRules({ ...piece, quantity: 1, status: 'ok' })).toEqual({
      canDecrease: false,
      canIncrease: true,
      decreaseTo: 0,
      increaseTo: 2,
      removeOnly: false,
      notice: null,
      fixTo: null,
      inTotal: true,
    });
    expect(lineRules({ ...piece, quantity: 2, status: 'ok' }).canDecrease).toBe(true);
    expect(
      lineRules({ ...piece, quantity: MAX_CART_LINE_QUANTITY, status: 'ok' }).canIncrease,
    ).toBe(false);
  });

  it('asks to lower a line with fewer available, and offers only lowering', () => {
    expect(lineRules({ ...piece, quantity: 3, status: 'insufficient_stock' })).toMatchObject({
      canDecrease: true,
      canIncrease: false,
      removeOnly: false,
      notice: 'insufficientStock',
      inTotal: true,
    });
  });

  it('offers only removal for a line no longer on sale', () => {
    expect(lineRules({ ...piece, quantity: 2, status: 'unavailable' })).toMatchObject({
      canDecrease: false,
      canIncrease: false,
      removeOnly: true,
      notice: 'unavailable',
      inTotal: false,
    });
  });

  it('moves fabric by its step, from its minimum up to 100 m (#374)', () => {
    expect(lineRules({ ...linen, quantity: 13, status: 'ok' })).toMatchObject({
      canDecrease: true,
      canIncrease: true,
      decreaseTo: 12,
      increaseTo: 14,
    });
    expect(lineRules({ ...linen, quantity: 5, status: 'ok' }).canDecrease).toBe(false);
    expect(lineRules({ ...linen, quantity: 99, status: 'ok' }).canIncrease).toBe(true);
    expect(lineRules({ ...linen, quantity: MAX_LENGTH_QUANTITY, status: 'ok' }).canIncrease).toBe(
      false,
    );
    const halfMetres = {
      kind: 'product',
      measure: 'length',
      minQuantity: 10,
      quantityStep: 5,
    } as const;
    expect(lineRules({ ...halfMetres, quantity: 15, status: 'ok' })).toMatchObject({
      decreaseTo: 10,
      increaseTo: 20,
    });
  });

  it('offers the nearest length that fits for a fabric line that no longer does (#374)', () => {
    expect(
      lineRules({ ...linen, minQuantity: 10, quantity: 6, status: 'invalid_quantity' }),
    ).toMatchObject({
      canDecrease: false,
      canIncrease: false,
      removeOnly: false,
      notice: 'invalidLength',
      fixTo: 10,
      inTotal: false,
    });
  });

  it('lets a sample only be removed, and leaves one no longer offered out of the total (ADR 0034)', () => {
    const sample = { ...piece, kind: 'sample', quantity: 1 } as const;
    expect(lineRules({ ...sample, status: 'ok' })).toMatchObject({
      removeOnly: true,
      notice: null,
      inTotal: true,
    });
    for (const status of ['unavailable', 'insufficient_stock'] as const) {
      expect(lineRules({ ...sample, status })).toMatchObject({
        removeOnly: true,
        notice: 'noSample',
        inTotal: false,
      });
    }
  });
});
