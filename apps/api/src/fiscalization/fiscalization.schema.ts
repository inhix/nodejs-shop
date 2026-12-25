import { FISCAL_RECEIPT_KINDS, FISCAL_RECEIPT_STATUSES } from '@shop/contracts';
import type { FiscalReceiptKind, FiscalReceiptStatus } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { id, moneyAmount, oneOf, timestamps } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { payments, refunds } from '../payments/payments.schema.js';
import { users } from '../users/users.schema.js';

/**
 * Fiscal receipts issued through Checkbox (ADR 0021): one sale receipt per card or COD payment,
 * one return receipt per refund. For card payments and returns our `id` is also the Checkbox
 * receipt ID, so a repeated create is recognized (`receipt.already_exists`) and never issues a
 * second receipt. A COD sale receipt is a draft at Checkbox under the waybill number, which
 * Checkbox fiscalizes itself when the parcel is collected (#303); it gets its own receipt ID.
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
    /** Sale receipts: the card or COD payment. */
    paymentId: uuid().references(() => payments.id, { onDelete: 'restrict' }),
    /** Return receipts: the refund (4i-2). */
    refundId: uuid().references(() => refunds.id, { onDelete: 'restrict' }),
    status: text().$type<FiscalReceiptStatus>().notNull().default('pending'),
    /** Kopiykas: the receipt total, equal to the payment or refund. */
    amount: moneyAmount(),
    /**
     * From Checkbox once `DONE`: the tax service's number and link for the receipt. Of a receipt
     * issued by hand only the number is known, as staff typed it.
     */
    fiscalCode: text(),
    taxUrl: text(),
    issuedAt: timestamp({ withTimezone: true }),
    /** Checkbox's reason when the receipt ended in `ERROR` or `CANCELLED`. */
    failureReason: text(),
    /**
     * Staff issued the receipt by hand after ours failed, and recorded it (#433 R3): when and who.
     * Checkbox does not know such a receipt by our `id`, so no return receipt can link to it.
     */
    recordedAt: timestamp({ withTimezone: true }),
    recordedBy: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** COD sale receipts (#303): the Nova Poshta waybill the draft is registered under. */
    waybillNumber: text(),
    /** COD sale receipts: the draft's ID at Checkbox, once registered. */
    draftRef: text(),
    /**
     * The receipt's ID at Checkbox when it is not our `id`: a COD receipt, which Checkbox creates
     * from the draft. Returns link to it.
     */
    providerReceiptId: uuid(),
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
    index('fiscal_receipts_recorded_by_idx').on(table.recordedBy),
    // One number, one receipt: `HandReceiptsService` looks a typed one up.
    index('fiscal_receipts_fiscal_code_idx').on(table.fiscalCode),
    // The nightly close waits for receipts still being issued (#261).
    index('fiscal_receipts_pending_idx')
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending'`),
    // Staff's overview and order filter (#493).
    index('fiscal_receipts_failed_idx')
      .on(table.updatedAt)
      .where(sql`${table.status} = 'failed'`),
    oneOf('fiscal_receipts_kind_valid', table.kind, FISCAL_RECEIPT_KINDS),
    oneOf('fiscal_receipts_status_valid', table.status, FISCAL_RECEIPT_STATUSES),
    check('fiscal_receipts_amount_positive', sql`${table.amount} > 0`),
    // A sale points at its payment, a return at its refund, never both (ADR 0021).
    check(
      'fiscal_receipts_kind_matches_source',
      sql`(${table.kind} = 'sale' AND ${table.paymentId} IS NOT NULL AND ${table.refundId} IS NULL)
        OR (${table.kind} = 'return' AND ${table.refundId} IS NOT NULL AND ${table.paymentId} IS NULL)`,
    ),
    // Only sale receipts come from a waybill draft.
    check(
      'fiscal_receipts_draft_is_sale',
      sql`${table.waybillNumber} IS NULL OR ${table.kind} = 'sale'`,
    ),
    check(
      'fiscal_receipts_draft_has_waybill',
      sql`${table.draftRef} IS NULL OR ${table.waybillNumber} IS NOT NULL`,
    ),
    // By hand: when it was issued is not known, only when it was recorded.
    check(
      'fiscal_receipts_issued_has_fiscal_code',
      sql`${table.status} <> 'issued' OR (${table.fiscalCode} IS NOT NULL AND (${table.issuedAt} IS NOT NULL OR ${table.recordedAt} IS NOT NULL))`,
    ),
    // One recorded by hand is final: nothing may put it back in the queue (#433 R3).
    check(
      'fiscal_receipts_recorded_is_issued',
      sql`(${table.recordedAt} IS NULL AND ${table.recordedBy} IS NULL)
        OR (${table.recordedAt} IS NOT NULL AND ${table.recordedBy} IS NOT NULL AND ${table.status} = 'issued')`,
    ),
  ],
);
