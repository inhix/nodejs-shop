import type { Measure } from '@shop/contracts';
import type { FiscalReceiptLine, FiscalReceiptRequest } from './fiscal-provider.js';

/** The order's shipping charge as a receipt line, when there is one. */
const SHIPPING_LINE = { code: 'SHIPPING', name: 'Доставка' } as const;

export interface SaleReceiptInput {
  readonly receiptId: string;
  readonly lines: readonly {
    name: string;
    sku: string;
    unitPrice: number;
    quantity: number;
    measure?: Measure;
  }[];
  readonly discount: number;
  readonly shipping: number;
  readonly email: string | null;
  /** Kopiykas the card payment took. */
  readonly paid: number;
  readonly taxCodes: readonly number[];
}

/** The receipt does not add up to what was paid: never sent (ADR 0021). */
export class ReceiptTotalMismatch extends Error {
  constructor(
    readonly receiptTotal: number,
    readonly paid: number,
  ) {
    super(`Receipt total ${String(receiptTotal)} differs from the payment ${String(paid)}`);
    this.name = 'ReceiptTotalMismatch';
  }
}

/**
 * The sale receipt for a card payment (ADR 0021): one line per order line (SKU, Ukrainian name,
 * unit price), a shipping line if the order charged for it, the order discount off the whole
 * receipt, and the card payment. The total must equal the payment.
 */
export function saleReceipt(input: SaleReceiptInput): FiscalReceiptRequest {
  const lines: FiscalReceiptLine[] = input.lines.map((line) => ({
    code: line.sku,
    name: line.name,
    unitPrice: line.unitPrice,
    quantity: line.quantity,
    ...(line.measure !== undefined && { measure: line.measure }),
  }));
  if (input.shipping > 0) lines.push({ ...SHIPPING_LINE, unitPrice: input.shipping, quantity: 1 });
  const total =
    lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0) - input.discount;
  if (total !== input.paid) throw new ReceiptTotalMismatch(total, input.paid);
  return {
    id: input.receiptId,
    kind: 'sale',
    lines,
    discount: input.discount,
    cardPayment: input.paid,
    taxCodes: input.taxCodes,
    email: input.email,
    relatedReceiptId: null,
  };
}

/**
 * The return receipt for a refund (ADR 0021, #261): refunds are always the full payment, so it
 * returns every line of the sale, with the same discount, linked to the sale receipt.
 */
export function returnReceipt(
  input: SaleReceiptInput & {
    readonly relatedReceiptId: string;
    readonly byBankTransfer: boolean;
  },
): FiscalReceiptRequest {
  return {
    ...saleReceipt(input),
    kind: 'return',
    relatedReceiptId: input.relatedReceiptId,
    byBankTransfer: input.byBankTransfer,
  };
}
