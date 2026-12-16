/**
 * Fiscal receipts (ADR 0021): a sale receipt for every card payment, a return receipt for every
 * refund, issued through Checkbox.
 */
export const FISCAL_RECEIPT_KINDS = ['sale', 'return'] as const;

/** `pending` until Checkbox reports it `DONE`; `failed` once staff must decide. */
export const FISCAL_RECEIPT_STATUSES = ['pending', 'issued', 'failed'] as const;

export type FiscalReceiptKind = (typeof FISCAL_RECEIPT_KINDS)[number];
export type FiscalReceiptStatus = (typeof FISCAL_RECEIPT_STATUSES)[number];
