import { Inject, Injectable } from '@nestjs/common';
import type { AdminFiscalReceipt } from '@shop/contracts';
import { and, asc, eq, gte } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { Attention } from '../platform/attention.js';
import { PaymentsService } from '../payments/payments.service.js';
import { fiscalReceipts } from './fiscalization.schema.js';
import { isReceiptRecordable } from './hand-receipts.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Staff's lists have only recent ones (#493): one nobody recorded would stay for good. */
const FAILED_RECEIPT_DAYS = 30;

/** A receipt as this module knows it: staff's names belong to the users module (#420). */
export type OrderReceipt = Omit<AdminFiscalReceipt, 'recordable' | 'recordedByName'>;

/** Reads receipts for the staff order view (#261); the API never issues them (the worker does). */
@Injectable()
export class FiscalReceiptsReader {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  /**
   * Receipts that failed lately: staff issue them by hand, then record them (#477 V3, #433 R3). Not
   * those of a cash-on-delivery parcel nobody has collected: they are listed once it is.
   */
  async needingStaff(): Promise<Attention[]> {
    const since = new Date(Date.now() - FAILED_RECEIPT_DAYS * DAY_MS);
    const rows = await this.db
      .select({
        id: fiscalReceipts.id,
        orderId: fiscalReceipts.orderId,
        kind: fiscalReceipts.kind,
        status: fiscalReceipts.status,
        paymentId: fiscalReceipts.paymentId,
        // Nothing writes a failed receipt again, unless it stops being failed.
        since: fiscalReceipts.updatedAt,
        amount: fiscalReceipts.amount,
      })
      .from(fiscalReceipts)
      .where(and(eq(fiscalReceipts.status, 'failed'), gte(fiscalReceipts.updatedAt, since)));
    const paid = await this.payments.succeededAmong(rows.flatMap((row) => row.paymentId ?? []));
    return rows
      .filter((row) => isReceiptRecordable(row, row.paymentId !== null && paid.has(row.paymentId)))
      .map(({ id, orderId, since, amount }) => ({
        id,
        orderId,
        since,
        amount,
        kind: 'receipt_failed',
      }));
  }

  async receiptsForOrder(orderId: string): Promise<OrderReceipt[]> {
    const rows = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.orderId, orderId))
      .orderBy(asc(fiscalReceipts.createdAt), asc(fiscalReceipts.id));
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      amount: { amount: row.amount, currency: 'UAH' },
      paymentId: row.paymentId,
      refundId: row.refundId,
      fiscalCode: row.fiscalCode,
      taxUrl: row.taxUrl,
      issuedAt: row.issuedAt?.toISOString() ?? null,
      failureReason: row.failureReason,
      recordedAt: row.recordedAt?.toISOString() ?? null,
      recordedBy: row.recordedBy,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
