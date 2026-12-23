import { describe, expect, it } from 'vitest';

import type { FiscalReceiptRequest } from '../fiscal-provider.js';
import { differingLineSums, sellPayload } from './checkbox.provider.js';

/** 1.3 m of fabric at 245,50 ₴/m (stored 2455 per 10 cm) and two pieces at 100 ₴. */
const receipt: FiscalReceiptRequest = {
  id: '01a27d00-0000-7000-8000-0000000000aa',
  kind: 'sale',
  lines: [
    { code: 'FAB-1', name: 'Льон', unitPrice: 2455, quantity: 13, measure: 'length' },
    { code: 'SHIRT-1', name: 'Сорочка', unitPrice: 10_000, quantity: 2 },
  ],
  discount: 0,
  cardPayment: 31_915 + 20_000,
  taxCodes: [],
  email: null,
  relatedReceiptId: null,
};

describe('Checkbox goods (ADR 0032)', () => {
  it('sends fabric in metres at the price per metre, and pieces as before', () => {
    expect(sellPayload(receipt).goods).toEqual([
      {
        good: { code: 'FAB-1', name: 'Льон', price: 24_550 },
        quantity: 1300,
        is_return: false,
      },
      {
        good: { code: 'SHIRT-1', name: 'Сорочка', price: 10_000 },
        quantity: 2000,
        is_return: false,
      },
    ]);
  });

  it("finds no difference when Checkbox's line sums are ours", () => {
    expect(differingLineSums(receipt, { goods: [{ sum: 31_915 }, { sum: 20_000 }] })).toEqual([]);
    expect(differingLineSums(receipt, { id: 'x' })).toEqual([]);
  });

  it('reports a line whose sum Checkbox computed differently', () => {
    expect(differingLineSums(receipt, { goods: [{ sum: 31_916 }, { sum: 20_000 }] })).toEqual([
      { code: 'FAB-1', ours: 31_915, theirs: 31_916 },
    ]);
  });
});
