import { describe, expect, it } from 'vitest';

import { sellPayload } from './checkbox/checkbox.provider.js';
import { ReceiptTotalMismatch, saleReceipt } from './receipt.js';

const input = {
  receiptId: 'receipt-1',
  lines: [
    { name: 'Кеди', sku: 'SNK-1', unitPrice: 45_000, quantity: 2 },
    { name: 'Шнурки', sku: 'LACE-1', unitPrice: 10_000, quantity: 1 },
  ],
  discount: 5_000,
  shipping: 0,
  email: 'olena@example.com',
  paid: 95_000,
  taxCodes: [],
};

describe('sale receipts (#259)', () => {
  it('has one line per order line and the discount off the whole receipt', () => {
    expect(saleReceipt(input)).toEqual({
      id: 'receipt-1',
      kind: 'sale',
      lines: [
        { code: 'SNK-1', name: 'Кеди', unitPrice: 45_000, quantity: 2 },
        { code: 'LACE-1', name: 'Шнурки', unitPrice: 10_000, quantity: 1 },
      ],
      discount: 5_000,
      cardPayment: 95_000,
      taxCodes: [],
      email: 'olena@example.com',
      relatedReceiptId: null,
    });
  });

  it('adds a shipping line when the order charged for shipping', () => {
    const receipt = saleReceipt({ ...input, shipping: 7_000, paid: 102_000 });
    expect(receipt.lines.at(-1)).toEqual({
      code: 'SHIPPING',
      name: 'Доставка',
      unitPrice: 7_000,
      quantity: 1,
    });
  });

  it('sells fabric by the metre, as the customer bought it (TN1 of #425)', () => {
    // 1.3 m at 245,50 ₴/m, stored as 13 steps of 10 cm (ADR 0032).
    const line = { name: 'Льон', sku: 'FAB-1', unitPrice: 2_455, quantity: 13 };
    const lines = [{ ...line, measure: 'length' as const }];
    const { goods } = sellPayload(saleReceipt({ ...input, lines, discount: 0, paid: 31_915 }));
    expect(goods).toMatchObject([{ good: { price: 24_550 }, quantity: 1_300 }]);
  });

  it('refuses a receipt that does not add up to the payment', () => {
    expect(() => saleReceipt({ ...input, paid: 95_001 })).toThrow(ReceiptTotalMismatch);
    expect(() => saleReceipt({ ...input, discount: 0 })).toThrow(ReceiptTotalMismatch);
  });

  it('sends Checkbox quantities in thousandths, and no discount, tax or email when there is none', () => {
    const payload = sellPayload(saleReceipt({ ...input, discount: 0, paid: 100_000, email: null }));
    expect(payload).toEqual({
      id: 'receipt-1',
      goods: [
        { good: { code: 'SNK-1', name: 'Кеди', price: 45_000 }, quantity: 2_000, is_return: false },
        {
          good: { code: 'LACE-1', name: 'Шнурки', price: 10_000 },
          quantity: 1_000,
          is_return: false,
        },
      ],
      payments: [{ type: 'CASHLESS', value: 100_000, label: 'Інтернет еквайринг' }],
    });
  });
});
