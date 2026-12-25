import { Inject, Injectable } from '@nestjs/common';
import type { AdminFiscalReceipt, AdminPayment } from '@shop/contracts';
import { and, asc, eq, ne } from 'drizzle-orm';

import type { Transaction } from '../database/drizzle.js';
import { PaymentsService } from '../payments/payments.service.js';
import { fiscalReceipts } from './fiscalization.schema.js';

export type HandReceiptOutcome =
  | 'recorded'
  /** The same number is there already: a repeat, or a colleague with the same receipt. */
  | 'already_recorded'
  /** Another number is there: the customer may have two receipts. */
  | 'recorded_differently'
  /** The number belongs to another receipt. */
  | 'code_taken'
  /** The shop still tries it, or has issued it. */
  | 'not_recordable'
  | 'not_found';

/**
 * Whether staff may record this receipt as issued by hand (#433 R3): it failed for good, which the
 * shop says only once Checkbox surely has not issued it (ADR 0021). A sale receipt also needs its
 * money: a cash-on-delivery one that failed before the parcel is collected gets another try with
 * a new waybill, and is not due yet.
 */
export function isReceiptRecordable(
  receipt: Pick<AdminFiscalReceipt, 'kind' | 'status'>,
  payment: Pick<AdminPayment, 'status'> | undefined,
): boolean {
  return (
    receipt.status === 'failed' && (receipt.kind === 'return' || payment?.status === 'succeeded')
  );
}

/** Receipts staff issued in Checkbox's cabinet, because the shop could not (#433 R3, ADR 0021). */
@Injectable()
export class HandReceiptsService {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  /**
   * The failed receipt becomes `issued` with the number staff read off theirs, so every job that
   * issues, retries or reports receipts leaves it alone like any other issued one. The caller holds
   * the transaction and writes the audit entry.
   */
  async record(
    orderId: string,
    recorded: { receiptId: string; fiscalCode: string; actorId: string },
    tx: Transaction,
  ): Promise<HandReceiptOutcome> {
    const { receiptId, fiscalCode, actorId } = recorded;
    // All of the order's, the oldest first as everywhere in this module: two people recording its
    // sale and its return must not both use one number.
    const rows = await tx
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.orderId, orderId))
      .orderBy(asc(fiscalReceipts.createdAt), asc(fiscalReceipts.id))
      .for('update');
    const receipt = rows.find((row) => row.id === receiptId);
    if (receipt === undefined) return 'not_found';
    if (receipt.recordedAt !== null) {
      return receipt.fiscalCode === fiscalCode ? 'already_recorded' : 'recorded_differently';
    }
    // A payment that succeeded stays so: it needs no lock.
    const payment = (await this.payments.paymentsForOrder(orderId, tx)).find(
      (candidate) => candidate.id === receipt.paymentId,
    );
    if (!isReceiptRecordable(receipt, payment)) return 'not_recordable';
    const [other] = await tx
      .select({ id: fiscalReceipts.id })
      .from(fiscalReceipts)
      .where(and(eq(fiscalReceipts.fiscalCode, fiscalCode), ne(fiscalReceipts.id, receiptId)))
      .limit(1);
    if (other !== undefined) return 'code_taken';
    // `failureReason` stays: it says why a person had to do it.
    await tx
      .update(fiscalReceipts)
      .set({ status: 'issued', fiscalCode, recordedAt: new Date(), recordedBy: actorId })
      .where(eq(fiscalReceipts.id, receiptId));
    return 'recorded';
  }
}
