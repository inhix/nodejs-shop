import { FISCAL_RECEIPT_KINDS, FISCAL_RECEIPT_STATUSES } from '@shop/contracts';
import type { FiscalReceiptKind, FiscalReceiptStatus } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { id, moneyAmount, oneOf, timestamps } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { payments, refunds } from '../payments/payments.schema.js';

/**
 * Fiscal receipts issued through Checkbox (ADR 0021): one sale receipt per card payment, one
 * return receipt per refund. Our `id` is also the Checkbox receipt ID, so a repeated create is
 * recognized (`receipt.already_exists`) and never issues a second receipt.
 */
export const fiscalReceipts = pgTable(
  'fiscal_receipts',
  {
    /** Also the Checkbox receipt `id`. */
    id: id(),
    // Orders are never deleted.
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    kind: text().$type<FiscalReceiptKind>().notNull(),
    /** Sale receipts: the card payment. */
    paymentId: uuid().references(() => payments.id, { onDelete: 'restrict' }),
    /** Return receipts: the refund (4i-2). */
    refundId: uuid().references(() => refunds.id, { onDelete: 'restrict' }),
    status: text().$type<FiscalReceiptStatus>().notNull().default('pending'),
    /** Kopiykas: the receipt total, equal to the payment or refund. */
    amount: moneyAmount(),
    /** From Checkbox once `DONE`: the tax service's number and link for the receipt. */
    fiscalCode: text(),
    taxUrl: text(),
    issuedAt: timestamp({ withTimezone: true }),
    /** Checkbox's reason when the receipt ended in `ERROR` or `CANCELLED`. */
    failureReason: text(),
    /** On a return receipt: the sale receipt it returns. */
    relatedReceiptId: uuid().references((): AnyPgColumn => fiscalReceipts.id, {
      onDelete: 'restrict',
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('fiscal_receipts_payment_id_key').on(table.paymentId),
    uniqueIndex('fiscal_receipts_refund_id_key').on(table.refundId),
    index('fiscal_receipts_order_id_idx').on(table.orderId),
    index('fiscal_receipts_related_receipt_id_idx').on(table.relatedReceiptId),
    // The nightly close waits for receipts still being issued (#261).
    index('fiscal_receipts_pending_idx')
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending'`),
    oneOf('fiscal_receipts_kind_valid', table.kind, FISCAL_RECEIPT_KINDS),
    oneOf('fiscal_receipts_status_valid', table.status, FISCAL_RECEIPT_STATUSES),
    check('fiscal_receipts_amount_positive', sql`${table.amount} > 0`),
    // A sale points at its payment, a return at its refund, never both (ADR 0021).
    check(
      'fiscal_receipts_kind_matches_source',
      sql`(${table.kind} = 'sale' AND ${table.paymentId} IS NOT NULL AND ${table.refundId} IS NULL)
        OR (${table.kind} = 'return' AND ${table.refundId} IS NOT NULL AND ${table.paymentId} IS NULL)`,
    ),
    check(
      'fiscal_receipts_issued_has_fiscal_code',
      sql`${table.status} <> 'issued' OR (${table.fiscalCode} IS NOT NULL AND ${table.issuedAt} IS NOT NULL)`,
    ),
  ],
);
