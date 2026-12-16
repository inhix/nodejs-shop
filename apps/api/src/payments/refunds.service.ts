import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminRefund, RefundStatus } from '@shop/contracts';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { PAYMENT_PROVIDERS, PaymentProviderError } from './payment-provider.js';
import type { PaymentProviders } from './payment-provider.js';
import { refundFailed, refundRequested, refundSucceeded } from './payments.events.js';
import { payments, refunds } from './payments.schema.js';

/** How often reconciliation asks about a processing refund: soon at first, then hourly (#255). */
const RECHECK_FIRST_HOUR_MS = 5 * 60 * 1000;
const RECHECK_LATER_MS = 60 * 60 * 1000;
/** A refund still unconfirmed after this is reported, then checked daily (decision 4). */
const UNCONFIRMED_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const RECHECK_UNCONFIRMED_MS = 24 * 60 * 60 * 1000;

/** Processing refunds one reconciliation pass checks. */
const RECONCILE_BATCH = 100;
/** Orders and stuck refunds one catch-up run handles; the next run takes the rest. */
const CATCH_UP_BATCH = 200;
/** After a refusal, the catch-up asks the provider again only this much later (#257, Q5). */
const AFTER_FAILURE_MS = 24 * 60 * 60 * 1000;

type Refund = typeof refunds.$inferSelect;

export interface RefundForReceipt {
  readonly id: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly status: RefundStatus;
  /** Kopiykas: always the full payment. */
  readonly amount: number;
  /** When the money went back (5-minute rule). */
  readonly settledAt: Date;
}

/** What recording a bank transfer came to (#257). */
export type RecordOutcome = 'recorded' | 'already_recorded' | 'nothing_to_record';

/** What one attempt at the provider came to. */
export type RefundOutcome = 'succeeded' | 'processing' | 'failed' | 'done' | 'retry';

/**
 * Refunds (ADR 0022, #255). A refund is always the full payment. Creating one writes
 * `refund.requested`; only the `payments.refund` job calls the provider, and it first asks
 * whether the payment is already reversed, so a retry after a lost answer never refunds twice.
 * A refund is confirmed by the payment's `reversed` update (webhook or reconciliation): then, in
 * one transaction, it becomes `succeeded`, an order refund completes the order, and
 * `refund.succeeded` is written (return receipts, 4i).
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProviders,
  ) {}

  /**
   * The refund for an order in `refund_pending` (ADR 0011): its card payment through the
   * provider, or its COD payment by bank transfer (staff record it, 4h-2). Idempotent: an order
   * whose payment already has a live refund is left alone. Returns whether it created one.
   */
  async requestForOrder(orderId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [payment] = await tx
        .select({
          id: payments.id,
          method: payments.method,
          amount: payments.amount,
          currency: payments.currency,
        })
        .from(payments)
        .where(
          and(
            eq(payments.orderId, orderId),
            eq(payments.status, 'succeeded'),
            isNull(payments.excessReason),
          ),
        );
      if (payment === undefined) {
        this.logger.error({ orderId }, 'Order to refund has no succeeded payment');
        return false;
      }
      const [refund] = await tx
        .insert(refunds)
        .values({
          paymentId: payment.id,
          orderId,
          reason: 'order',
          method: payment.method === 'card' ? 'provider' : 'bank_transfer',
          amount: payment.amount,
          currency: payment.currency,
        })
        .onConflictDoNothing()
        .returning();
      if (refund === undefined) return false;
      if (refund.method === 'provider') await this.announce(refund, tx);
      this.logger.log({ orderId, refundId: refund.id, method: refund.method }, 'Refund requested');
      return true;
    });
  }

  /**
   * The refund for a payment recorded as excess (paid twice, or after the order was cancelled;
   * ADR 0019): always through the provider, never touching the order (#257). Idempotent.
   */
  async requestForExcess(paymentId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [payment] = await tx
        .select({
          id: payments.id,
          orderId: payments.orderId,
          method: payments.method,
          amount: payments.amount,
          currency: payments.currency,
        })
        .from(payments)
        .where(
          and(
            eq(payments.id, paymentId),
            eq(payments.status, 'succeeded'),
            isNotNull(payments.excessReason),
          ),
        );
      if (payment?.method !== 'card') {
        this.logger.error(
          { paymentId },
          'Excess payment to refund is not a succeeded card payment',
        );
        return false;
      }
      const [refund] = await tx
        .insert(refunds)
        .values({
          paymentId: payment.id,
          orderId: payment.orderId,
          reason: 'excess',
          method: 'provider',
          amount: payment.amount,
          currency: payment.currency,
        })
        .onConflictDoNothing()
        .returning();
      if (refund === undefined) return false;
      await this.announce(refund, tx);
      this.logger.log({ paymentId, refundId: refund.id }, 'Excess payment refund requested');
      return true;
    });
  }

  /**
   * Staff sent a COD order's money back by bank transfer (#257): its pending bank-transfer refund
   * becomes `succeeded`, with who recorded it and the bank's reference; the order completes in
   * the same transaction (ADR 0022). The caller holds the transaction and writes the audit entry.
   */
  async recordBankTransfer(
    orderId: string,
    recorded: { actorId: string; reference: string | null },
    tx: Transaction,
  ): Promise<{ outcome: RecordOutcome; refundId: string | null }> {
    const [pending] = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.orderId, orderId),
          eq(refunds.method, 'bank_transfer'),
          eq(refunds.status, 'pending'),
        ),
      )
      .for('update');
    if (pending === undefined) {
      const [done] = await tx
        .select({ id: refunds.id })
        .from(refunds)
        .where(
          and(
            eq(refunds.orderId, orderId),
            eq(refunds.method, 'bank_transfer'),
            eq(refunds.status, 'succeeded'),
          ),
        );
      return done === undefined
        ? { outcome: 'nothing_to_record', refundId: null }
        : { outcome: 'already_recorded', refundId: done.id };
    }
    await tx
      .update(refunds)
      .set({ recordedBy: recorded.actorId, reference: recorded.reference })
      .where(eq(refunds.id, pending.id));
    await this.settle(pending.id, null, tx);
    return { outcome: 'recorded', refundId: pending.id };
  }

  /** What a return receipt needs from a refund (ADR 0021, #261); undefined if there is none. */
  async refundForReceipt(refundId: string): Promise<RefundForReceipt | undefined> {
    const [row] = await this.db
      .select({
        id: refunds.id,
        paymentId: refunds.paymentId,
        orderId: refunds.orderId,
        status: refunds.status,
        amount: refunds.amount,
        providerModifiedAt: refunds.providerModifiedAt,
        updatedAt: refunds.updatedAt,
      })
      .from(refunds)
      .where(eq(refunds.id, refundId));
    if (row === undefined) return undefined;
    const { providerModifiedAt, updatedAt, ...refund } = row;
    // The provider's time when it reported one; otherwise when we recorded it as succeeded.
    return { ...refund, settledAt: providerModifiedAt ?? updatedAt };
  }

  /** An order's refunds for the staff view, oldest first, failed ones included (#257). */
  async refundsForOrder(orderId: string): Promise<AdminRefund[]> {
    const rows = await this.db
      .select()
      .from(refunds)
      .where(eq(refunds.orderId, orderId))
      .orderBy(asc(refunds.createdAt), asc(refunds.id));
    return rows.map((row) => ({
      id: row.id,
      paymentId: row.paymentId,
      reason: row.reason,
      method: row.method,
      status: row.status,
      amount: { amount: row.amount, currency: row.currency },
      failureReason: row.failureReason,
      reference: row.reference,
      recordedBy: row.recordedBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /**
   * One attempt at the provider for a refund (the `payments.refund` job). `retry` means try
   * again later (the provider did not answer); anything else is settled for this attempt.
   */
  async process(refundId: string): Promise<RefundOutcome> {
    const [refund] = await this.db.select().from(refunds).where(eq(refunds.id, refundId));
    if (refund === undefined) throw new Error(`No refund ${refundId}`);
    if (refund.method !== 'provider' || !['pending', 'processing'].includes(refund.status)) {
      return 'done';
    }
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.id, refund.paymentId));
    if (
      payment?.providerRef === null ||
      payment === undefined ||
      payment.provider === 'nova_poshta'
    ) {
      throw new Error(`Refund ${refundId} has no card payment to return`);
    }
    const client = this.providers.get(payment.provider);
    if (client === undefined) {
      this.logger.error({ refundId, provider: payment.provider }, 'No credentials to refund with');
      return 'retry';
    }
    try {
      // Already reversed (an earlier attempt whose answer was lost, or by hand): just settle.
      const current = await client.fetchStatus({
        providerRef: payment.providerRef,
        expiresAt: payment.expiresAt,
      });
      if (current?.status === 'reversed') {
        await this.db.transaction((tx) => this.settle(refund.id, current.modifiedAt, tx));
        return 'succeeded';
      }
      if (refund.status === 'processing') return 'processing';
      const result = await client.refund(
        { providerRef: payment.providerRef, amount: refund.amount },
        refund.id,
      );
      if (result.status === 'succeeded') {
        await this.db.transaction((tx) => this.settle(refund.id, result.modifiedAt, tx));
        return 'succeeded';
      }
      if (result.status === 'processing') {
        await this.db
          .update(refunds)
          .set({
            status: 'processing',
            providerModifiedAt: result.modifiedAt,
            lastCheckedAt: sql`now()`,
          })
          .where(and(eq(refunds.id, refund.id), eq(refunds.status, 'pending')));
        return 'processing';
      }
      await this.fail(refund, result.failureReason);
      return 'failed';
    } catch (error) {
      if (error instanceof PaymentProviderError && !error.retryable) {
        await this.fail(refund, error.message);
        return 'failed';
      }
      this.logger.warn(
        { refundId, err: error },
        'Refund not sent yet: the provider did not answer',
      );
      return 'retry';
    }
  }

  /**
   * A `reversed` update for a payment (`PaymentsService.applyUpdate`, in its transaction): it
   * confirms our open refund, or records one made outside the shop (`manual`, staff alerted).
   */
  async onReversed(
    payment: { id: string; orderId: string; amount: number; currency: string },
    modifiedAt: Date,
    tx: Transaction,
  ): Promise<void> {
    const [open] = await tx
      .select()
      .from(refunds)
      .where(
        and(eq(refunds.paymentId, payment.id), inArray(refunds.status, ['pending', 'processing'])),
      )
      .for('update');
    if (open !== undefined) {
      await this.settle(open.id, modifiedAt, tx);
      return;
    }
    const [done] = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(and(eq(refunds.paymentId, payment.id), eq(refunds.status, 'succeeded')));
    if (done !== undefined) return;
    const [manual] = await tx
      .insert(refunds)
      .values({
        paymentId: payment.id,
        orderId: payment.orderId,
        reason: 'manual',
        method: 'provider',
        status: 'succeeded',
        amount: payment.amount,
        currency: payment.currency,
        providerModifiedAt: modifiedAt,
      })
      .onConflictDoNothing()
      .returning();
    if (manual === undefined) return;
    await this.tellSucceeded(manual, tx);
    // ADR 0022: the order is left alone; staff decide whether to cancel it.
    this.logger.error(
      { paymentId: payment.id, orderId: payment.orderId, refundId: manual.id },
      'Payment refunded outside the shop',
    );
  }

  /**
   * Asks the providers about processing refunds (the reconciliation job, every 5 minutes): each
   * every 5 minutes in its first hour, then hourly; after 14 days unconfirmed it is reported and
   * asked daily. Returns how many it settled.
   */
  async reconcile(now: Date = new Date()): Promise<number> {
    const due = await this.db
      .select()
      .from(refunds)
      .where(
        and(
          eq(refunds.status, 'processing'),
          or(
            isNull(refunds.lastCheckedAt),
            lt(
              refunds.lastCheckedAt,
              sql`${now}::timestamptz - (CASE
                WHEN ${refunds.createdAt} > ${now}::timestamptz - make_interval(secs => ${RECHECK_LATER_MS / 1000}) THEN make_interval(secs => ${RECHECK_FIRST_HOUR_MS / 1000})
                WHEN ${refunds.createdAt} > ${now}::timestamptz - make_interval(secs => ${UNCONFIRMED_AFTER_MS / 1000}) THEN make_interval(secs => ${RECHECK_LATER_MS / 1000})
                ELSE make_interval(secs => ${RECHECK_UNCONFIRMED_MS / 1000})
              END)`,
            ),
          ),
        ),
      )
      .orderBy(sql`${refunds.lastCheckedAt} ASC NULLS FIRST`, asc(refunds.id))
      .limit(RECONCILE_BATCH);
    let settled = 0;
    for (const refund of due) {
      if (now.getTime() - refund.createdAt.getTime() > UNCONFIRMED_AFTER_MS) {
        this.logger.error(
          { refundId: refund.id, orderId: refund.orderId },
          'Refund unconfirmed for 14 days',
        );
      }
      const outcome = await this.process(refund.id);
      if (outcome === 'succeeded') settled += 1;
      else {
        await this.db.update(refunds).set({ lastCheckedAt: now }).where(eq(refunds.id, refund.id));
      }
    }
    return settled;
  }

  /**
   * Refunds for orders already in `refund_pending` without one (decision 2): the catch-up job,
   * hourly. Covers orders that entered it before refunds existed, and any event missed later.
   */
  async requestMissing(now: Date = new Date()): Promise<{ created: number; resent: number }> {
    let created = 0;
    for (const orderId of await this.orders.idsInStatus('refund_pending', CATCH_UP_BATCH)) {
      // A provider that refused is asked again once a day, not hourly (#257, Q5).
      if (await this.failedRecently(orderId, now)) continue;
      if (await this.requestForOrder(orderId)) created += 1;
    }
    // Card refunds still `pending` an hour on: their job ran out of retries (provider down for
    // hours) or never ran. Asked again; `process` checks the provider first, so never twice.
    const stuck = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.status, 'pending'),
          eq(refunds.method, 'provider'),
          lt(refunds.createdAt, new Date(now.getTime() - RECHECK_LATER_MS)),
        ),
      )
      .orderBy(asc(refunds.createdAt))
      .limit(CATCH_UP_BATCH);
    let resent = 0;
    for (const { id } of stuck) {
      if ((await this.process(id)) !== 'retry') resent += 1;
    }
    return { created, resent };
  }

  /** Whether the order's latest refund failed within the last day. */
  private async failedRecently(orderId: string, now: Date): Promise<boolean> {
    const [latest] = await this.db
      .select({ status: refunds.status, updatedAt: refunds.updatedAt })
      .from(refunds)
      .where(eq(refunds.orderId, orderId))
      .orderBy(desc(refunds.createdAt), desc(refunds.id))
      .limit(1);
    return (
      latest?.status === 'failed' && now.getTime() - latest.updatedAt.getTime() < AFTER_FAILURE_MS
    );
  }

  /** `succeeded`, with the order's `refund_completed` and `refund.succeeded`, once. */
  private async settle(refundId: string, modifiedAt: Date | null, tx: Transaction): Promise<void> {
    const [refund] = await tx
      .update(refunds)
      .set({ status: 'succeeded', providerModifiedAt: modifiedAt, failureReason: null })
      .where(and(eq(refunds.id, refundId), inArray(refunds.status, ['pending', 'processing'])))
      .returning();
    if (refund === undefined) return;
    if (refund.reason === 'order') {
      const result = await this.orders.applyEvent(
        refund.orderId,
        { type: 'refund_completed', actor: 'system' },
        null,
        tx,
      );
      if (!result.ok) {
        this.logger.error(
          { refundId, orderId: refund.orderId, error: result.error.kind },
          'Refund succeeded but the order could not complete it',
        );
      }
    }
    await this.tellSucceeded(refund, tx);
    this.logger.log({ refundId, orderId: refund.orderId }, 'Refund succeeded');
  }

  private async fail(refund: Refund, reason: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [failed] = await tx
        .update(refunds)
        .set({ status: 'failed', failureReason: (reason ?? 'refused').slice(0, 200) })
        .where(and(eq(refunds.id, refund.id), inArray(refunds.status, ['pending', 'processing'])))
        .returning({ id: refunds.id });
      if (failed === undefined) return;
      // Staff must look: the money is still with the shop; the alert email consumes it (#265).
      await this.outbox.write(
        refundFailed,
        {
          aggregateType: 'refund',
          aggregateId: refund.id,
          payload: {
            refundId: refund.id,
            orderId: refund.orderId,
            paymentId: refund.paymentId,
            reason: refund.reason,
          },
        },
        tx,
      );
    });
    this.logger.error({ refundId: refund.id, orderId: refund.orderId, reason }, 'Refund refused');
  }

  private async announce(refund: Refund, tx: Transaction): Promise<void> {
    await this.outbox.write(
      refundRequested,
      {
        aggregateType: 'refund',
        aggregateId: refund.id,
        payload: {
          refundId: refund.id,
          orderId: refund.orderId,
          paymentId: refund.paymentId,
          reason: refund.reason,
        },
      },
      tx,
    );
  }

  private async tellSucceeded(refund: Refund, tx: Transaction): Promise<void> {
    await this.outbox.write(
      refundSucceeded,
      {
        aggregateType: 'refund',
        aggregateId: refund.id,
        payload: {
          refundId: refund.id,
          orderId: refund.orderId,
          paymentId: refund.paymentId,
          reason: refund.reason,
        },
      },
      tx,
    );
  }
}
