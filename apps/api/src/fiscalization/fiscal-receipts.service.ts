import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, sql } from 'drizzle-orm';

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
}

export const FISCAL_SETTINGS = Symbol('FISCAL_SETTINGS');

/** Checkbox's 5-minute rule (ADR 0021): later than this after the bank transaction is logged. */
const LATE_RECEIPT_MS = 5 * 60 * 1000;
/** How long the nightly close waits for receipts still being issued (#261, decision 3). */
const CLOSE_WAIT_MS = 5 * 60 * 1000;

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
   * The sale receipt for a succeeded card payment. Throws when trying again later may work (the
   * register did not answer, the receipt is still being created); the job retries then.
   */
  async issueSale(paymentId: string): Promise<SaleOutcome> {
    if (this.provider === undefined) return 'not_configured';
    const payment = await this.payments.paymentForReceipt(paymentId);
    // COD payments get no receipt in Phase 4; excess payments wait for the accountant (ADR 0021).
    if (
      payment?.method !== 'card' ||
      payment.status !== 'succeeded' ||
      payment.excessReason !== null
    ) {
      return 'skipped';
    }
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
      context: { paymentId, orderId: payment.orderId },
      transactionAt: payment.takenAt,
    });
  }

  /**
   * The return receipt for a succeeded refund (ADR 0021, #261), linked to the sale receipt of the
   * refunded payment. Waits (throws, so the job retries) while that sale receipt is not issued
   * yet; a payment that never gets a sale receipt (excess, COD) gets no return receipt either.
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
      if (payment?.method === 'card' && payment.excessReason === null) {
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
        relatedReceiptId: sale.id,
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
    return this.send(this.provider, row.id, receipt, {
      context: { refundId, orderId: refund.orderId },
      transactionAt: refund.settledAt,
    });
  }

  /**
   * Sends a built receipt: an open shift, the create (a repeat is read back), the outcome. A
   * refusal or a Checkbox error is final (`failed`); an outage or a receipt still being created
   * throws, so the job retries.
   */
  private async send(
    provider: FiscalProvider,
    receiptId: string,
    receipt: FiscalReceiptRequest,
    meta: { context: Record<string, string>; transactionAt: Date | null },
  ): Promise<SaleOutcome> {
    try {
      await withShiftLock(this.redis, () => provider.ensureShiftOpen());
      // The 5-minute rule (ADR 0021): online receipts only until it is answered; a late one is
      // logged so the accountant's answer can be checked against real cases.
      if (
        meta.transactionAt !== null &&
        Date.now() - meta.transactionAt.getTime() > LATE_RECEIPT_MS
      ) {
        this.logger.warn(
          { receiptId, kind: receipt.kind, ...meta.context, transactionAt: meta.transactionAt },
          'Fiscal receipt created more than 5 minutes after its bank transaction',
        );
      }
      await provider.createReceipt(receipt);
    } catch (error) {
      if (error instanceof FiscalProviderError && !error.retryable) {
        await this.fail(receiptId, error.code ?? 'refused', {
          ...meta.context,
          error: error.message,
        });
        return 'failed';
      }
      throw error;
    }
    const outcome = await provider.receiptOutcome(receiptId);
    if (outcome.status === 'pending') {
      throw new FiscalProviderError(`Receipt ${receiptId} is still being fiscalized`, {
        retryable: true,
      });
    }
    if (outcome.status === 'failed') {
      await this.fail(receiptId, outcome.reason, meta.context);
      return 'failed';
    }
    await this.db
      .update(fiscalReceipts)
      .set({
        status: 'issued',
        fiscalCode: outcome.fiscalCode,
        taxUrl: outcome.taxUrl,
        issuedAt: outcome.issuedAt,
      })
      .where(eq(fiscalReceipts.id, receiptId));
    this.logger.log(
      { receiptId, kind: receipt.kind, ...meta.context },
      receipt.kind === 'sale' ? 'Sale receipt issued' : 'Return receipt issued',
    );
    return 'issued';
  }

  /**
   * Closes the day's shift (the nightly job, #261). First waits, up to 5 minutes, while receipts
   * started in the last hour are still pending, because Checkbox closes a shift only once all its
   * transactions are done; then closes it. Throws (the job retries) when that is not possible yet.
   */
  async closeShift(
    options: { waitMs?: number; pollMs?: number } = {},
  ): Promise<'closed' | 'no_shift' | 'not_configured'> {
    if (this.provider === undefined) return 'not_configured';
    const deadline = Date.now() + (options.waitMs ?? CLOSE_WAIT_MS);
    for (;;) {
      const [unfinished] = await this.db
        .select({ id: fiscalReceipts.id })
        .from(fiscalReceipts)
        .where(
          and(
            eq(fiscalReceipts.status, 'pending'),
            gt(fiscalReceipts.createdAt, sql`now() - interval '1 hour'`),
          ),
        )
        .limit(1);
      if (unfinished === undefined) break;
      if (Date.now() > deadline) {
        this.logger.warn(
          { receiptId: unfinished.id },
          'Closing the shift with a receipt still pending',
        );
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 10_000));
    }
    const provider = this.provider;
    const result = await withShiftLock(this.redis, () => provider.closeShift());
    if (result === 'closed') this.logger.log('Fiscal shift closed');
    return result;
  }

  /** Test register outside production, real one in it; checked once per process. */
  private async checkRegister(provider: FiscalProvider): Promise<void> {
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

  private async fail(
    receiptId: string,
    reason: string,
    context: Record<string, unknown>,
  ): Promise<void> {
    const failureReason = reason.slice(0, 200);
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(fiscalReceipts)
        .set({ status: 'failed', failureReason })
        .where(eq(fiscalReceipts.id, receiptId))
        .returning({ orderId: fiscalReceipts.orderId, kind: fiscalReceipts.kind });
      if (row === undefined) return;
      // Staff must look: the payment or refund has no receipt; the alert email consumes it (#265).
      await this.outbox.write(
        fiscalReceiptFailed,
        {
          aggregateType: 'fiscal_receipt',
          aggregateId: receiptId,
          payload: { receiptId, orderId: row.orderId, kind: row.kind, reason: failureReason },
        },
        tx,
      );
    });
    this.logger.error({ receiptId, reason, ...context }, 'Fiscal receipt failed');
  }
}
