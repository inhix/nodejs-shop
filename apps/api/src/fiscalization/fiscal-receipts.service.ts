import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { withShiftLock } from './checkbox/shift-lock.js';
import { FISCAL_PROVIDER, FiscalProviderError } from './fiscal-provider.js';
import type { FiscalProvider } from './fiscal-provider.js';
import { fiscalReceipts } from './fiscalization.schema.js';
import { ReceiptTotalMismatch, saleReceipt } from './receipt.js';

/** How the shop's register must be set up (ADR 0021, #259). */
export interface FiscalSettings {
  /** Tax rate codes for every line; empty when the goods are not taxable. */
  readonly taxCodes: readonly number[];
  /** Outside production a test register is required; in production a real one. */
  readonly requireTestRegister: boolean;
}

export const FISCAL_SETTINGS = Symbol('FISCAL_SETTINGS');

/** What one run of the sale receipt job came to. */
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
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider | undefined,
    @Inject(FISCAL_SETTINGS) private readonly settings: FiscalSettings,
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
    let receipt;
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

    const provider = this.provider;
    try {
      await withShiftLock(this.redis, () => provider.ensureShiftOpen());
      await provider.createReceipt(receipt);
    } catch (error) {
      if (error instanceof FiscalProviderError && !error.retryable) {
        await this.fail(row.id, error.code ?? 'refused', { paymentId, error: error.message });
        return 'failed';
      }
      throw error;
    }
    const outcome = await provider.receiptOutcome(row.id);
    if (outcome.status === 'pending') {
      throw new FiscalProviderError(`Receipt ${row.id} is still being fiscalized`, {
        retryable: true,
      });
    }
    if (outcome.status === 'failed') {
      await this.fail(row.id, outcome.reason, { paymentId });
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
      .where(eq(fiscalReceipts.id, row.id));
    this.logger.log(
      { receiptId: row.id, paymentId, orderId: payment.orderId },
      'Sale receipt issued',
    );
    return 'issued';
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
    await this.db
      .update(fiscalReceipts)
      .set({ status: 'failed', failureReason: reason.slice(0, 200) })
      .where(eq(fiscalReceipts.id, receiptId));
    // Staff must look: the payment has no receipt (an alert comes with 4m).
    this.logger.error({ receiptId, reason, ...context }, 'Fiscal receipt failed');
  }
}
