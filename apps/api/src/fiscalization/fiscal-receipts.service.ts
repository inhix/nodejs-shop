import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { withShiftLock } from './checkbox/shift-lock.js';
import { FISCAL_PROVIDER, FiscalProviderError } from './fiscal-provider.js';
import type { FiscalProvider, FiscalReceiptRequest } from './fiscal-provider.js';
import { fiscalReceiptFailed } from './fiscalization.events.js';
import { fiscalReceipts } from './fiscalization.schema.js';
import { ReceiptTotalMismatch, returnReceipt, saleReceipt } from './receipt.js';

/** How the shop's register must be set up (ADR 0021, #259). */
export interface FiscalSettings {
  /** Tax rate codes for every line; empty when the goods are not taxable. */
  readonly taxCodes: readonly number[];
  /** Outside production a test register is required; in production a real one. */
  readonly requireTestRegister: boolean;
  /** COD receipts through the provider's Nova Poshta waybill flow (#303). */
  readonly codReceipts: boolean;
}

export const FISCAL_SETTINGS = Symbol('FISCAL_SETTINGS');

/** What one run of a receipt job came to. */
export type SaleOutcome = 'issued' | 'already_issued' | 'failed' | 'skipped' | 'not_configured';

/** The register is the wrong kind for this environment: no receipt may be issued (ADR 0021). */
export class WrongRegisterError extends Error {
  constructor(isTest: boolean) {
    super(
      isTest
        ? 'A test Checkbox register in production: no receipts are issued'
        : 'A real Checkbox register outside production: no receipts are issued',
    );
    this.name = 'WrongRegisterError';
  }
}

/**
 * Fiscal receipts (ADR 0021). Issuing is idempotent: the row is created once per payment, our
 * row ID is the Checkbox receipt ID, and an already created receipt is only read back.
 */
@Injectable()
export class FiscalReceiptsService {
  private readonly logger = new Logger(FiscalReceiptsService.name);
  /** The register checked once per process, before its first receipt. */
  private registerChecked = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider | undefined,
    @Inject(FISCAL_SETTINGS) private readonly settings: FiscalSettings,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * The sale receipt for a succeeded card payment, an excess one included (the accountant, #301:
   * paid twice or after the order was cancelled gets a sale receipt, then a return one). Throws when trying again later may work (the
   * register did not answer, the receipt is still being created); the job retries then.
   */
  async issueSale(paymentId: string): Promise<SaleOutcome> {
    if (this.provider === undefined) return 'not_configured';
    const payment = await this.payments.paymentForReceipt(paymentId);
    // COD receipts come from Checkbox's Nova Poshta waybill flow, not from here (#301).
    if (payment?.method !== 'card' || payment.status !== 'succeeded') return 'skipped';
    await this.db
      .insert(fiscalReceipts)
      .values({ orderId: payment.orderId, kind: 'sale', paymentId, amount: payment.amount })
      .onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, paymentId));
    if (row === undefined) throw new Error(`No receipt row for payment ${paymentId}`);
    if (row.status === 'issued') return 'already_issued';
    // Staff decide about a failed receipt; repeating the job does not overrule them.
    if (row.status === 'failed') return 'failed';

    await this.checkRegister(this.provider);
    const contents = await this.orders.receiptContents(payment.orderId);
    if (contents === undefined) throw new Error(`No order ${payment.orderId}`);
    let receipt: FiscalReceiptRequest;
    try {
      receipt = saleReceipt({
        receiptId: row.id,
        lines: contents.lines,
        discount: contents.discount,
        shipping: contents.shipping,
        email: contents.email,
        paid: payment.amount,
        taxCodes: this.settings.taxCodes,
      });
    } catch (error) {
      if (!(error instanceof ReceiptTotalMismatch)) throw error;
      await this.fail(row.id, 'total_mismatch', {
        paymentId,
        total: error.receiptTotal,
        paid: error.paid,
      });
      return 'failed';
    }
    return this.send(this.provider, row.id, receipt, {
      paymentId,
      orderId: payment.orderId,
    });
  }

  /**
   * The return receipt for a succeeded refund (ADR 0021, #261), linked to the sale receipt of the
   * refunded payment. Waits (throws, so the job retries) while that sale receipt is not issued
   * yet; a payment that never gets a sale receipt here (COD) gets no return receipt either.
   */
  async issueReturn(refundId: string): Promise<SaleOutcome> {
    if (this.provider === undefined) return 'not_configured';
    const refund = await this.refunds.refundForReceipt(refundId);
    if (refund?.status !== 'succeeded') return 'skipped';
    const [sale] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, refund.paymentId));
    if (sale === undefined) {
      const payment = await this.payments.paymentForReceipt(refund.paymentId);
      // Would it get a sale receipt? Then its job has not run yet: wait for it.
      if (payment?.method === 'card') {
        throw new FiscalProviderError(`Refund ${refundId} waits for its sale receipt`, {
          retryable: true,
        });
      }
      return 'skipped';
    }
    if (sale.status === 'pending') {
      throw new FiscalProviderError(`Refund ${refundId} waits for its sale receipt`, {
        retryable: true,
      });
    }

    await this.db
      .insert(fiscalReceipts)
      .values({
        orderId: refund.orderId,
        kind: 'return',
        refundId,
        amount: refund.amount,
        relatedReceiptId: sale.id,
      })
      .onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.refundId, refundId));
    if (row === undefined) throw new Error(`No receipt row for refund ${refundId}`);
    if (row.status === 'issued') return 'already_issued';
    if (row.status === 'failed') return 'failed';
    if (sale.recordedAt !== null) {
      // Checkbox does not know that receipt by our ID, and staff's number is no ID: the return is
      // made by hand too, and `fail` tells them (#433 R3).
      await this.fail(row.id, 'sale_receipt_by_hand', { refundId, saleReceiptId: sale.id });
      return 'failed';
    }
    if (sale.status === 'failed') {
      // Nothing to return against: staff settle the sale first (decision 1).
      await this.fail(row.id, 'sale_receipt_failed', { refundId, saleReceiptId: sale.id });
      return 'failed';
    }

    await this.checkRegister(this.provider);
    const contents = await this.orders.receiptContents(refund.orderId);
    if (contents === undefined) throw new Error(`No order ${refund.orderId}`);
    let receipt: FiscalReceiptRequest;
    try {
      receipt = returnReceipt({
        receiptId: row.id,
        lines: contents.lines,
        discount: contents.discount,
        shipping: contents.shipping,
        email: contents.email,
        paid: refund.amount,
        taxCodes: this.settings.taxCodes,
        // A COD receipt has Checkbox's own ID (#303).
        relatedReceiptId: sale.providerReceiptId ?? sale.id,
        byBankTransfer: refund.method === 'bank_transfer',
      });
    } catch (error) {
      if (!(error instanceof ReceiptTotalMismatch)) throw error;
      await this.fail(row.id, 'total_mismatch', {
        refundId,
        total: error.receiptTotal,
        paid: error.paid,
      });
      return 'failed';
    }
    return this.send(this.provider, row.id, receipt, { refundId, orderId: refund.orderId });
  }

  /**
   * Sends a built receipt: an open shift, the create (a repeat is read back), the outcome. Only a
   * refusal of the receipt itself or a Checkbox error is final (`failed`). Anything else (an
   * outage, a register that is not ready, a receipt still being created) throws, so the job
   * retries and `MissingReceiptsService` goes on after it (#472).
   */
  private async send(
    provider: FiscalProvider,
    receiptId: string,
    receipt: FiscalReceiptRequest,
    context: Record<string, string>,
  ): Promise<SaleOutcome> {
    await withShiftLock(this.redis, () => provider.ensureShiftOpen());
    let refusal: FiscalProviderError | undefined;
    try {
      // No 5-minute check: offline mode is not needed (the accountant, #301; ADR 0021).
      await provider.createReceipt(receipt);
    } catch (error) {
      if (!(error instanceof FiscalProviderError) || error.retryable) throw error;
      refusal = error;
    }
    // Read back after a refusal too: an earlier try whose answer was lost may have created the
    // receipt, and staff would then issue a second one (#472 T4).
    const outcome = await provider.receiptOutcome(receiptId);
    if (outcome.status === 'not_found' && refusal !== undefined) {
      return this.fail(receiptId, refusal.code ?? 'refused', {
        ...context,
        error: refusal.message,
      });
    }
    if (outcome.status === 'pending' || outcome.status === 'not_found') {
      throw new FiscalProviderError(`Receipt ${receiptId} is still being fiscalized`, {
        retryable: true,
      });
    }
    if (outcome.status === 'failed') return this.fail(receiptId, outcome.reason, context);
    const [saved] = await this.db
      .update(fiscalReceipts)
      .set({
        status: 'issued',
        fiscalCode: outcome.fiscalCode,
        taxUrl: outcome.taxUrl,
        issuedAt: outcome.issuedAt,
        failureReason: null,
      })
      .where(and(eq(fiscalReceipts.id, receiptId), isNull(fiscalReceipts.recordedAt)))
      .returning({ id: fiscalReceipts.id });
    if (saved === undefined) {
      // Another worker gave it up and staff issued it by hand, all while this one was sending it.
      // Their number stays on the order; the other one is only here.
      this.logger.error(
        { receiptId, fiscalCode: outcome.fiscalCode, ...context },
        'Checkbox issued a receipt that staff recorded by hand: the customer has two',
      );
      return 'already_issued';
    }
    this.logger.log(
      { receiptId, kind: receipt.kind, ...context },
      receipt.kind === 'sale' ? 'Sale receipt issued' : 'Return receipt issued',
    );
    return 'issued';
  }

  /**
   * Closes the day's shift (the nightly job, #261). Throws (the job retries) while receipts started
   * in the last hour are still pending, because Checkbox closes a shift only once all its
   * transactions are done; `evenIfPending` closes it anyway. Never waits here: receipts are issued
   * by the same queue, one job at a time, so waiting would hold up the very receipts it waits for
   * (#472 T12). Throws for the wrong register too: a development worker with live keys must not end
   * the shop's real shift (#427 O10).
   */
  async closeShift(
    options: { evenIfPending?: boolean } = {},
  ): Promise<'closed' | 'no_shift' | 'not_configured'> {
    if (this.provider === undefined) return 'not_configured';
    await this.checkRegister(this.provider);
    const [unfinished] = await this.db
      .select({ id: fiscalReceipts.id })
      .from(fiscalReceipts)
      .where(
        and(
          eq(fiscalReceipts.status, 'pending'),
          // A COD draft waits for its parcel, not for this shift (#303).
          isNull(fiscalReceipts.waybillNumber),
          gt(fiscalReceipts.createdAt, sql`now() - interval '1 hour'`),
        ),
      )
      .limit(1);
    if (unfinished !== undefined) {
      if (options.evenIfPending !== true) {
        throw new FiscalProviderError('Receipts of this shift are still being issued', {
          retryable: true,
        });
      }
      this.logger.warn(
        { receiptId: unfinished.id },
        'Closing the shift with a receipt still pending',
      );
    }
    const provider = this.provider;
    const result = await withShiftLock(this.redis, () => provider.closeShift());
    if (result === 'closed') this.logger.log('Fiscal shift closed');
    return result;
  }

  /** The right register with an open shift: throws when no receipt could be issued now (#472). */
  async prepareRegister(provider: FiscalProvider): Promise<void> {
    await this.checkRegister(provider);
    await withShiftLock(this.redis, () => provider.ensureShiftOpen());
  }

  /** The real register in the real shop, a test one everywhere else; checked once per process. */
  async checkRegister(provider: FiscalProvider): Promise<void> {
    if (this.registerChecked) return;
    const register = await provider.registerInfo();
    if (register.isTest !== this.settings.requireTestRegister) {
      this.logger.error(
        { isTest: register.isTest },
        'Wrong Checkbox register for this environment',
      );
      throw new WrongRegisterError(register.isTest);
    }
    this.registerChecked = true;
  }

  /**
   * Marks a pending receipt failed and alerts staff (`fiscal_receipt.failed`, #265). One that
   * another worker has settled meanwhile stays as it is, without an alert (#472 T4).
   */
  async fail(
    receiptId: string,
    reason: string,
    context: Record<string, unknown>,
  ): Promise<'failed' | 'already_issued'> {
    const failureReason = reason.slice(0, 200);
    const failed = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(fiscalReceipts)
        .set({ status: 'failed', failureReason })
        .where(and(eq(fiscalReceipts.id, receiptId), eq(fiscalReceipts.status, 'pending')))
        .returning({
          orderId: fiscalReceipts.orderId,
          kind: fiscalReceipts.kind,
          paymentId: fiscalReceipts.paymentId,
        });
      if (row === undefined) return false;
      // Staff must look: the payment or refund has no receipt; the alert email consumes it (#265).
      await this.outbox.write(
        fiscalReceiptFailed,
        {
          aggregateType: 'fiscal_receipt',
          aggregateId: receiptId,
          payload: { receiptId, ...row, reason: failureReason },
        },
        tx,
      );
      return true;
    });
    if (failed) {
      this.logger.error({ receiptId, reason, ...context }, 'Fiscal receipt failed');
      return 'failed';
    }
    const [row] = await this.db
      .select({ status: fiscalReceipts.status })
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.id, receiptId));
    return row?.status === 'issued' ? 'already_issued' : 'failed';
  }
}
