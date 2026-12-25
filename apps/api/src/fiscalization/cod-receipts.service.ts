import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { ShipmentsService } from '../shipping/shipments.service.js';
import { FISCAL_PROVIDER, FiscalProviderError } from './fiscal-provider.js';
import type { FiscalProvider, FiscalReceiptRequest } from './fiscal-provider.js';
import { FISCAL_SETTINGS, FiscalReceiptsService } from './fiscal-receipts.service.js';
import type { FiscalSettings } from './fiscal-receipts.service.js';
import { fiscalReceipts } from './fiscalization.schema.js';
import { ReceiptTotalMismatch, saleReceipt } from './receipt.js';

export type CodDraftOutcome =
  'registered' | 'already_registered' | 'failed' | 'skipped' | 'not_configured';

export type CodReceiptOutcome =
  'issued' | 'already_issued' | 'failed' | 'skipped' | 'not_configured';

/** Parcels stop being tracked after 60 days, so no receipt can be this late. */
const LATE_RECEIPT_DAYS = 90;

/**
 * COD receipts through the provider's Nova Poshta waybill flow (#303, ADR 0021): a draft
 * registered under the COD waybill, which the provider fiscalizes itself when the customer
 * collects the parcel; then read back and recorded, so a later refund's return links to it.
 * Methods that may work if tried later throw, so their job retries.
 */
@Injectable()
export class CodReceiptsService {
  private readonly logger = new Logger(CodReceiptsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider | undefined,
    @Inject(FISCAL_SETTINGS) private readonly settings: FiscalSettings,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
    @Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService,
  ) {}

  /** Registers the draft for a new COD waybill (`shipment.waybill_created`). */
  async registerDraft(shipmentId: string): Promise<CodDraftOutcome> {
    const provider = this.configured();
    if (provider === undefined) return 'not_configured';
    const waybill = await this.shipments.waybillForReceipt(shipmentId);
    // A card order's waybill, or one staff cancelled before this ran.
    if (waybill?.codAmount == null || waybill.status === 'cancelled') return 'skipped';
    const payment = (await this.payments.paymentsForOrder(waybill.orderId)).find(
      (candidate) =>
        candidate.method === 'cod' &&
        (candidate.status === 'created' || candidate.status === 'succeeded'),
    );
    if (payment === undefined) return 'skipped';

    await this.db
      .insert(fiscalReceipts)
      .values({
        orderId: waybill.orderId,
        kind: 'sale',
        paymentId: payment.id,
        amount: waybill.codAmount,
        waybillNumber: waybill.waybillNumber,
      })
      .onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, payment.id));
    if (row === undefined) throw new Error(`No receipt row for payment ${payment.id}`);
    if (row.status === 'issued') return 'already_registered';
    const moved = row.waybillNumber !== waybill.waybillNumber;
    // Staff decide about a refused draft. A new waybill for a parcel not collected yet is a new
    // chance: they have fixed the cause (#423 M5).
    if (row.status === 'failed' && !(moved && payment.status === 'created')) return 'failed';
    if (!moved && row.draftRef !== null) {
      return 'already_registered';
    }
    if (moved) {
      // A new waybill for the order (the old one cancelled): its draft goes, if it is still there.
      if (row.draftRef !== null) await provider.deleteCodDraft(row.draftRef);
      const [reopened] = await this.db
        .update(fiscalReceipts)
        .set({
          status: 'pending',
          failureReason: null,
          waybillNumber: waybill.waybillNumber,
          draftRef: null,
          amount: waybill.codAmount,
        })
        // Collected and recorded by staff while the old draft was being deleted (#433 R3).
        .where(and(eq(fiscalReceipts.id, row.id), ne(fiscalReceipts.status, 'issued')))
        .returning({ id: fiscalReceipts.id });
      if (reopened === undefined) return 'already_registered';
    }

    await this.receipts.checkRegister(provider);
    const contents = await this.orders.receiptContents(waybill.orderId);
    if (contents === undefined) throw new Error(`No order ${waybill.orderId}`);
    const context = { shipmentId, orderId: waybill.orderId, paymentId: payment.id };
    let receipt: FiscalReceiptRequest;
    try {
      receipt = saleReceipt({
        receiptId: row.id,
        lines: contents.lines,
        discount: contents.discount,
        shipping: contents.shipping,
        email: contents.email,
        paid: waybill.codAmount,
        taxCodes: this.settings.taxCodes,
      });
    } catch (error) {
      if (!(error instanceof ReceiptTotalMismatch)) throw error;
      await this.receipts.fail(row.id, 'total_mismatch', {
        ...context,
        total: error.receiptTotal,
        paid: error.paid,
      });
      return 'failed';
    }
    let draftRef: string;
    try {
      // The provider takes no ID of ours: a retry after a lost answer finds the first draft.
      draftRef =
        (await provider.findCodDraft(waybill.waybillNumber, waybill.createdAt)) ??
        (await provider.createCodDraft(receipt, waybill.waybillNumber));
    } catch (error) {
      if (error instanceof FiscalProviderError && !error.retryable) {
        await this.receipts.fail(row.id, error.code ?? 'refused', {
          ...context,
          error: error.message,
        });
        return 'failed';
      }
      throw error;
    }
    await this.db
      .update(fiscalReceipts)
      .set({ draftRef })
      .where(
        and(eq(fiscalReceipts.id, row.id), eq(fiscalReceipts.waybillNumber, waybill.waybillNumber)),
      );
    this.logger.log(context, 'COD receipt draft registered');
    return 'registered';
  }

  /**
   * The parcel was collected (`payment.succeeded` for a COD payment): records the receipt the
   * provider issued from the draft. Throws while it has not yet (the job retries for about a day).
   */
  async recordCollected(paymentId: string): Promise<CodReceiptOutcome> {
    const outcome = await this.record(paymentId);
    if (outcome === 'waiting') {
      throw new FiscalProviderError(`COD receipt for payment ${paymentId} is not issued yet`, {
        retryable: true,
      });
    }
    return outcome;
  }

  /**
   * Receipts issued only after `recordCollected` ran out of attempts, by the provider itself or by
   * staff from its draft (#423 M12). A refund meanwhile could not get its return receipt, so that
   * is issued now. Returns how many sale receipts it recorded.
   */
  async recordLate(): Promise<number> {
    if (this.configured() === undefined) return 0;
    const waiting = await this.db
      .select({ paymentId: fiscalReceipts.paymentId, orderId: fiscalReceipts.orderId })
      .from(fiscalReceipts)
      .where(
        and(
          eq(fiscalReceipts.status, 'pending'),
          isNotNull(fiscalReceipts.draftRef),
          gt(fiscalReceipts.createdAt, sql`now() - make_interval(days => ${LATE_RECEIPT_DAYS})`),
        ),
      )
      .orderBy(asc(fiscalReceipts.createdAt));
    const returns = new Set<string>();
    let recorded = 0;
    for (const { paymentId, orderId } of waiting) {
      // Only sale receipts have a draft (CHECK fiscal_receipts_draft_is_sale).
      if (paymentId === null || (await this.recordOne(paymentId)) !== 'issued') continue;
      recorded += 1;
      for (const refund of await this.refunds.refundsForOrder(orderId)) {
        if (refund.paymentId === paymentId && refund.status === 'succeeded') returns.add(refund.id);
      }
    }
    for (const refundId of await this.unfinishedReturns()) returns.add(refundId);
    for (const refundId of returns) await this.receipts.issueReturn(refundId);
    if (recorded > 0) this.logger.warn({ recorded }, 'COD receipts recorded late');
    return recorded;
  }

  /** One draft the provider refuses to show must not hold up the others; an outage ends the run. */
  private async recordOne(paymentId: string): Promise<CodReceiptOutcome | 'waiting'> {
    try {
      return await this.record(paymentId);
    } catch (error) {
      if (!(error instanceof FiscalProviderError) || error.retryable) throw error;
      this.logger.error({ paymentId, err: error }, 'COD receipt draft cannot be read');
      return 'failed';
    }
  }

  /** COD return receipts a run started and could not finish: their own jobs gave up long ago. */
  private async unfinishedReturns(): Promise<string[]> {
    const sale = alias(fiscalReceipts, 'sale');
    const rows = await this.db
      .select({ refundId: fiscalReceipts.refundId })
      .from(fiscalReceipts)
      .innerJoin(sale, eq(sale.id, fiscalReceipts.relatedReceiptId))
      .where(
        and(
          eq(fiscalReceipts.status, 'pending'),
          isNotNull(sale.waybillNumber),
          lt(fiscalReceipts.createdAt, sql`now() - interval '1 day'`),
        ),
      );
    return rows.flatMap((row) => row.refundId ?? []);
  }

  private async record(paymentId: string): Promise<CodReceiptOutcome | 'waiting'> {
    const provider = this.configured();
    if (provider === undefined) return 'not_configured';
    const payment = await this.payments.paymentForReceipt(paymentId);
    if (payment?.method !== 'cod' || payment.status !== 'succeeded') return 'skipped';
    const [row] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, paymentId));
    if (row?.status === 'issued') return 'already_issued';
    if (row?.status === 'failed') return 'failed';
    // Not registered yet, or Checkbox has not seen the parcel collected.
    if (row?.draftRef == null) return 'waiting';
    const context = { paymentId, orderId: payment.orderId };
    const draft = await provider.codDraft(row.draftRef);
    if (draft.status === 'waiting') return 'waiting';
    if (draft.status === 'failed') {
      await this.receipts.fail(row.id, draft.reason, context);
      return 'failed';
    }
    const outcome = await provider.receiptOutcome(draft.receiptId);
    if (outcome.status === 'pending' || outcome.status === 'not_found') return 'waiting';
    if (outcome.status === 'failed') {
      await this.receipts.fail(row.id, outcome.reason, context);
      return 'failed';
    }
    await this.db
      .update(fiscalReceipts)
      .set({
        status: 'issued',
        providerReceiptId: draft.receiptId,
        fiscalCode: outcome.fiscalCode,
        taxUrl: outcome.taxUrl,
        issuedAt: outcome.issuedAt,
      })
      .where(and(eq(fiscalReceipts.id, row.id), eq(fiscalReceipts.status, 'pending')));
    this.logger.log({ ...context, receiptId: row.id }, 'COD fiscal receipt recorded');
    return 'issued';
  }

  /**
   * The waybill will not be collected (staff cancelled it, or the parcel came back): its draft is
   * deleted at the provider, and our receipt with it. So is a refused one: there is no sale, and
   * staff could never clear it. A failed receipt of a collected parcel stays: the sale took place.
   */
  async dropDraft(shipmentId: string): Promise<'dropped' | 'none' | 'not_configured'> {
    // Not the setting: a draft registered before it was switched off is still cleaned up.
    const provider = this.provider;
    if (provider === undefined) return 'not_configured';
    const waybill = await this.shipments.waybillForReceipt(shipmentId);
    if (waybill === undefined) return 'none';
    const [row] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(
        and(
          eq(fiscalReceipts.orderId, waybill.orderId),
          eq(fiscalReceipts.waybillNumber, waybill.waybillNumber),
          ne(fiscalReceipts.status, 'issued'),
        ),
      );
    if (row === undefined) return 'none';
    if (row.status === 'failed' && (await this.isPaid(row.paymentId))) return 'none';
    if (row.draftRef !== null) await provider.deleteCodDraft(row.draftRef);
    await this.db.delete(fiscalReceipts).where(
      and(
        eq(fiscalReceipts.id, row.id),
        eq(fiscalReceipts.status, row.status),
        // Another worker may have moved it to a new waybill meanwhile (#423 M10).
        eq(fiscalReceipts.waybillNumber, waybill.waybillNumber),
      ),
    );
    this.logger.log({ shipmentId, orderId: waybill.orderId }, 'COD receipt draft dropped');
    return 'dropped';
  }

  private async isPaid(paymentId: string | null): Promise<boolean> {
    if (paymentId === null) return false;
    return (await this.payments.succeededAmong([paymentId])).has(paymentId);
  }

  private configured(): FiscalProvider | undefined {
    return this.settings.codReceipts ? this.provider : undefined;
  }
}
