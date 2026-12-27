import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminPayment, AdminRefund, RefundStatus } from '@shop/contracts';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import type { Attention } from '../platform/attention.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { PAYMENT_PROVIDERS, PaymentProviderError } from './payment-provider.js';
import type {
  PaymentProvider,
  PaymentProviders,
  ProviderUpdate,
  RefundRequestState,
  RefundResult,
} from './payment-provider.js';
import {
  refundFailed,
  refundRequested,
  refundReturnedToCard,
  refundSucceeded,
  refundWaitingForIncome,
} from './payments.events.js';
import { payments, refunds } from './payments.schema.js';

/** How often reconciliation asks about a processing refund: soon at first, then hourly (#255). */
const RECHECK_FIRST_HOUR_MS = 5 * 60 * 1000;
const RECHECK_LATER_MS = 60 * 60 * 1000;
/** A refund still unconfirmed after this is reported, then checked daily (decision 4). */
const UNCONFIRMED_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const RECHECK_UNCONFIRMED_MS = 24 * 60 * 60 * 1000;

/** Processing refunds one reconciliation pass checks. */
const RECONCILE_BATCH = 100;
/**
 * How long one run may keep starting provider checks (#472 T10): a refund can take three calls at
 * their 10 s timeout, and the payments queue does nothing else meanwhile. The next run goes on with
 * the refunds that waited longest.
 */
const BUDGET_MS = 30 * 1000;

/**
 * Kept as the `failure_reason` of a `processing` refund that LiqPay pays out of the shop's next
 * payments (#472 T6). Only LiqPay's callback, or staff after 14 days, confirms such a refund.
 */
const FROM_FUTURE_INCOME = 'from_future_income';

/** A refund staff still have to send from the bank and record: COD (#257), or a refused card one. */
const WAITING_FOR_TRANSFER = { method: 'bank_transfer', status: 'pending' } as const;

/** A refund as this module knows it: staff's names belong to the users module (#420). */
export type OrderRefund = Omit<AdminRefund, 'recordedByName' | 'recordable'>;

/** Whether staff still have to send this refund by bank transfer. */
export function isWaitingForTransfer(refund: Pick<AdminRefund, 'method' | 'status'>): boolean {
  return (
    refund.method === WAITING_FOR_TRANSFER.method && refund.status === WAITING_FOR_TRANSFER.status
  );
}

/**
 * Whether `recordBankTransfer` would record this refund (#415): a transfer staff send, or one
 * LiqPay pays from later payments and has not confirmed in 14 days (#472 T6).
 */
export function isRecordable(
  refund: Pick<AdminRefund, 'method' | 'status' | 'failureReason'> & { createdAt: string | Date },
): boolean {
  return (
    isWaitingForTransfer(refund) ||
    (refund.status === 'processing' &&
      refund.failureReason === FROM_FUTURE_INCOME &&
      Date.now() - new Date(refund.createdAt).getTime() > UNCONFIRMED_AFTER_MS)
  );
}

/** Whether a completed order's payment can still be given back: it has no refund yet (#472 T9). */
export function isReturnableLate(
  payments: readonly Pick<AdminPayment, 'id' | 'status' | 'excessReason'>[],
  refunds: readonly Pick<AdminRefund, 'paymentId'>[],
): boolean {
  const paid = payments.find(
    (payment) => payment.status === 'succeeded' && payment.excessReason === null,
  );
  return paid !== undefined && !refunds.some((refund) => refund.paymentId === paid.id);
}

/**
 * The refund `switchToTransfer` would take over (#472 T1): the oldest payment whose card refund
 * was refused and that has no other refund open or done. None while a transfer waits to be
 * recorded, so staff always know which money they are recording.
 */
export function refusedRefund<Row extends Pick<AdminRefund, 'paymentId' | 'method' | 'status'>>(
  refunds: readonly Row[],
): Row | undefined {
  if (refunds.some((refund) => isWaitingForTransfer(refund))) return undefined;
  const settledOrOpen = new Set(
    refunds.filter((refund) => refund.status !== 'failed').map((refund) => refund.paymentId),
  );
  const [first] = refunds.filter((refund) => !settledOrOpen.has(refund.paymentId));
  // The latest try of that payment: the one a reversal would confirm.
  return refunds.findLast(
    (refund) => refund.paymentId === first?.paymentId && refund.method === 'provider',
  );
}

/** The provider's latest word on this refund's own request; undefined when it lists none. */
function requestState(
  current: ProviderUpdate | null,
  refundId: string,
): RefundRequestState['status'] | undefined {
  return current?.refundRequests?.findLast((request) => request.refundId === refundId)?.status;
}

/** Orders and stuck refunds one catch-up run handles; the next run takes the rest. */
const CATCH_UP_BATCH = 200;
/** After a refusal, the catch-up asks the provider again only this much later (#257, Q5). */
const AFTER_FAILURE_MS = 24 * 60 * 60 * 1000;
/**
 * How long one run holds a pending refund while it talks to the provider: well over its two or
 * three calls at the 10 s timeout. A run that died frees it after this.
 */
const CLAIM_MS = 2 * 60 * 1000;

type Refund = typeof refunds.$inferSelect;
type OtherRefund = ReturnType<typeof alias<typeof refunds, 'other'>>;

export interface RefundForReceipt {
  readonly id: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly method: (typeof refunds.$inferSelect)['method'];
  readonly status: RefundStatus;
  /** Kopiykas: always the full payment. */
  readonly amount: number;
  /** When the money went back (5-minute rule). */
  readonly settledAt: Date;
}

/**
 * What recording a bank transfer came to (#257). `recorded_differently`: somebody recorded it
 * already, and not with what is recorded now, so the money may have been sent twice (#472 T11).
 */
export type RecordOutcome =
  'recorded' | 'already_recorded' | 'recorded_differently' | 'nothing_to_record';

/**
 * What one attempt at the provider came to. `in_flight`: another run is sending this refund
 * right now, so this one leaves it alone.
 */
export type RefundOutcome = 'succeeded' | 'processing' | 'failed' | 'done' | 'retry' | 'in_flight';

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
   * whose payment already has a live refund is left alone, unless that refund was made outside the
   * shop: the money is back, so the order is completed. Returns whether it created one.
   */
  async requestForOrder(orderId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const payment = await this.lockOrderPayment(orderId, tx);
      if (payment === undefined) return false;
      if ((await this.createOrderRefund(payment, tx)) !== undefined) return true;
      await this.completeIfRefundedOutside(orderId, payment.id, tx);
      return false;
    });
  }

  /**
   * `requestForOrder` for its event. An event can come again (`requeue-events`): a provider that
   * refused within the last day is not asked again then, just as the catch-up job waits (#257, Q5).
   */
  async requestForOrderEvent(orderId: string, now: Date = new Date()): Promise<boolean> {
    if (await this.failedRecently(orderId, now)) return false;
    return this.requestForOrder(orderId);
  }

  /** `requestForExcess` for its event, under the same rule. */
  async requestForExcessEvent(paymentId: string, now: Date = new Date()): Promise<boolean> {
    const [refused] = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.paymentId, paymentId),
          eq(refunds.status, 'failed'),
          gt(refunds.updatedAt, new Date(now.getTime() - AFTER_FAILURE_MS)),
        ),
      )
      .limit(1);
    if (refused !== undefined) return false;
    return this.requestForExcess(paymentId);
  }

  /**
   * The refund of a completed order the shop takes back after its return period (#472 T9), in the
   * caller's transaction. Undefined when its payment has any refund, also a refused one: that is
   * tried again or replaced by a transfer. The caller checks the order's status.
   */
  async requestLateReturn(orderId: string, tx: Transaction): Promise<string | undefined> {
    const payment = await this.lockOrderPayment(orderId, tx);
    if (payment === undefined) return undefined;
    const [earlier] = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id))
      .limit(1);
    if (earlier !== undefined) return undefined;
    return this.createOrderRefund(payment, tx);
  }

  /** The payment that paid the order, locked. */
  private async lockOrderPayment(orderId: string, tx: Transaction) {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.status, 'succeeded'),
          isNull(payments.excessReason),
        ),
      )
      // Payment before refund, as `applyUpdate` locks them (#472 T16).
      .for('update');
    if (payment === undefined) {
      this.logger.error({ orderId }, 'Order to refund has no succeeded payment');
    }
    return payment;
  }

  /** Undefined when the payment has a refund that did not fail. */
  private async createOrderRefund(
    payment: typeof payments.$inferSelect,
    tx: Transaction,
  ): Promise<string | undefined> {
    const { orderId } = payment;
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
    if (refund === undefined) return undefined;
    if (refund.method === 'provider') await this.announce(refund, tx);
    this.logger.log({ orderId, refundId: refund.id, method: refund.method }, 'Refund requested');
    return refund.id;
  }

  /**
   * An order cancelled after its payment was refunded in the provider's cabinet (a `manual`
   * refund): nothing is left to send, and no later update would complete it (#433 R1). Its return
   * receipt came with the `manual` refund, so `refund.succeeded` is not written again.
   */
  private async completeIfRefundedOutside(
    orderId: string,
    paymentId: string,
    tx: Transaction,
  ): Promise<void> {
    const [outside] = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.paymentId, paymentId),
          eq(refunds.reason, 'manual'),
          eq(refunds.status, 'succeeded'),
        ),
      );
    if (outside === undefined) return;
    // Only an order still in `refund_pending` can complete, so a repeat changes nothing.
    const result = await this.orders.applyEvent(
      orderId,
      { type: 'refund_completed', actor: 'system' },
      null,
      tx,
    );
    if (result.ok) {
      this.logger.log({ orderId, refundId: outside.id }, 'Order completed by an outside refund');
    }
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
        )
        // Payment before refund, as `applyUpdate` locks them (#472 T16).
        .for('update');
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
   * Whether the money of a refused card refund went back after all (staff refunded it in the
   * cabinet, or the refusal was wrong): then the refund is settled. Asked before staff are told to
   * send a transfer. Throws a retryable `PaymentProviderError` while that is not certain: no
   * readable answer, a refund still running at the bank, or no credentials here (#484 X1). A
   * provider that refuses to answer (a closed merchant account) is no reason to keep the customer
   * waiting.
   */
  async settleIfReversed(refundId: string): Promise<boolean> {
    const [row] = await this.db
      .select({
        paymentId: payments.id,
        provider: payments.provider,
        providerRef: payments.providerRef,
        expiresAt: payments.expiresAt,
      })
      .from(refunds)
      .innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(eq(refunds.id, refundId));
    if (row === undefined || row.providerRef === null || row.provider === 'nova_poshta') {
      throw new Error(`Refund ${refundId} has no card payment to ask about`);
    }
    const client = this.providers.get(row.provider);
    if (client === undefined) {
      this.logger.error({ refundId, provider: row.provider }, 'No credentials to check a refund');
      throw new PaymentProviderError(row.provider, 'No credentials here', { retryable: true });
    }
    let current: Awaited<ReturnType<PaymentProvider['fetchStatus']>>;
    try {
      current = await client.fetchStatus({
        providerRef: row.providerRef,
        expiresAt: row.expiresAt,
      });
    } catch (error) {
      if (!(error instanceof PaymentProviderError) || error.retryable) throw error;
      this.logger.error({ refundId, err: error }, 'Provider refused a refund status check');
      return false;
    }
    if (current?.status !== 'reversed' || current.fromFutureIncome === true) {
      // `succeeded`: done at the bank, and the payment is about to read `reversed`.
      // Partly returned: a transfer of the whole amount would pay that part twice.
      if (
        current?.partlyReversed === true ||
        current?.fromFutureIncome === true ||
        current?.refundRequests?.some((request) => request.status !== 'failed') === true
      ) {
        throw new PaymentProviderError(row.provider, 'A refund is still running at the provider', {
          retryable: true,
        });
      }
      return false;
    }
    const { modifiedAt } = current;
    await this.db.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, row.paymentId))
        .for('update');
      // As a webhook would: meanwhile a retry or a transfer may have become the live refund.
      if (payment !== undefined) await this.onReversed(payment, modifiedAt, tx);
    });
    return true;
  }

  /**
   * Replaces a refused card refund by a bank transfer that staff will send and record (#472 T1).
   * As the payment's one live refund it stops the daily retries from this moment on, so the
   * money cannot go back both ways. Undefined when the payment has a live refund again (a retry
   * just started, or it was settled).
   */
  async switchToTransfer(refundId: string, tx: Transaction): Promise<string | undefined> {
    const [refused] = await tx.select().from(refunds).where(eq(refunds.id, refundId));
    if (refused === undefined) throw new Error(`No refund ${refundId}`);
    // Payment before refund, as `applyUpdate` locks them (#472 T16).
    await tx
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.id, refused.paymentId))
      .for('update');
    const [transfer] = await tx
      .insert(refunds)
      .values({
        paymentId: refused.paymentId,
        orderId: refused.orderId,
        reason: refused.reason,
        ...WAITING_FOR_TRANSFER,
        amount: refused.amount,
        currency: refused.currency,
      })
      .onConflictDoNothing()
      .returning({ id: refunds.id });
    return transfer?.id;
  }

  /**
   * Staff sent an order's money back by bank transfer (#257, #472): the pending refund they name
   * becomes `succeeded`, with who recorded it and the bank's reference; the order completes in
   * the same transaction (ADR 0022). Or they saw in LiqPay's cabinet that a refund it never
   * confirmed is with the customer (`isRecordable`). A repeat that says something else than what
   * is recorded is refused: two people may have sent the money. The caller holds the transaction
   * and writes the audit entry.
   */
  async recordBankTransfer(
    orderId: string,
    recorded: { refundId: string; actorId: string; reference: string | null },
    tx: Transaction,
  ): Promise<{ outcome: RecordOutcome; refundId: string | null }> {
    const { refundId, actorId, reference } = recorded;
    const [refund] = await tx
      .select()
      .from(refunds)
      .where(and(eq(refunds.id, refundId), eq(refunds.orderId, orderId)))
      .for('update');
    if (refund?.status === 'succeeded') {
      // Without a number only the same person's click is surely the same transfer.
      const same =
        refund.reference === reference && (reference !== null || refund.recordedBy === actorId);
      return {
        outcome: refund.method === 'provider' || same ? 'already_recorded' : 'recorded_differently',
        refundId,
      };
    }
    if (refund === undefined || !isRecordable(refund)) {
      return { outcome: 'nothing_to_record', refundId: null };
    }
    if (refund.method === 'bank_transfer') {
      await tx
        .update(refunds)
        .set({ recordedBy: actorId, reference })
        .where(eq(refunds.id, refundId));
    }
    await this.settle(refundId, null, tx);
    return { outcome: 'recorded', refundId };
  }

  /** Refunds that succeeded in this time, for missing return receipts (#472). */
  async succeededBetween(from: Date, to: Date): Promise<{ id: string; paymentId: string }[]> {
    return this.db
      .select({ id: refunds.id, paymentId: refunds.paymentId })
      .from(refunds)
      .where(
        and(
          eq(refunds.status, 'succeeded'),
          gt(refunds.updatedAt, from),
          lt(refunds.updatedAt, to),
        ),
      )
      .orderBy(asc(refunds.updatedAt), asc(refunds.id));
  }

  /** What a return receipt needs from a refund (ADR 0021, #261); undefined if there is none. */
  async refundForReceipt(refundId: string): Promise<RefundForReceipt | undefined> {
    const [row] = await this.db
      .select({
        id: refunds.id,
        paymentId: refunds.paymentId,
        orderId: refunds.orderId,
        method: refunds.method,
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

  /**
   * Refunds that wait for a person (#477 V3), as the order page tells it: a transfer still to be
   * sent, and a payment whose refund was refused, with no other one open or done. That one waits
   * since its first refusal: the daily tries only add to it. Also what only staff can finish (#571):
   * an order not sent yet whose money somebody returned in the provider's cabinet, and a refund
   * LiqPay has not confirmed in 14 days (`isRecordable`).
   */
  async needingStaff(): Promise<Attention[]> {
    const other = alias(refunds, 'other');
    const notSent = await this.orders.allIdsInStatuses(['paid', 'confirmed', 'fulfilling']);
    const [transfers, refused, outside, unconfirmed] = await Promise.all([
      this.db
        .select({
          id: refunds.id,
          orderId: refunds.orderId,
          since: refunds.createdAt,
          amount: refunds.amount,
        })
        .from(refunds)
        .where(
          and(
            eq(refunds.method, WAITING_FOR_TRANSFER.method),
            eq(refunds.status, WAITING_FOR_TRANSFER.status),
          ),
        ),
      this.db
        .selectDistinctOn([refunds.paymentId], {
          id: refunds.paymentId,
          orderId: refunds.orderId,
          since: refunds.updatedAt,
          amount: refunds.amount,
        })
        .from(refunds)
        .where(
          and(
            eq(refunds.status, 'failed'),
            notExists(this.refundOf(other, refunds.paymentId, ne(other.status, 'failed'))),
          ),
        )
        .orderBy(asc(refunds.paymentId), asc(refunds.updatedAt)),
      this.db
        .select({
          id: refunds.paymentId,
          orderId: refunds.orderId,
          since: refunds.createdAt,
          amount: refunds.amount,
        })
        .from(refunds)
        .innerJoin(payments, eq(payments.id, refunds.paymentId))
        .where(
          and(
            inArray(refunds.orderId, notSent),
            eq(refunds.reason, 'manual'),
            ne(refunds.status, 'failed'),
            isNull(payments.excessReason),
          ),
        ),
      this.db
        .select({
          id: refunds.id,
          orderId: refunds.orderId,
          createdAt: refunds.createdAt,
          amount: refunds.amount,
        })
        .from(refunds)
        .where(
          and(
            eq(refunds.status, 'processing'),
            eq(refunds.failureReason, FROM_FUTURE_INCOME),
            lt(refunds.createdAt, new Date(Date.now() - UNCONFIRMED_AFTER_MS)),
          ),
        ),
    ]);
    return [
      ...transfers.map((row) => ({ ...row, kind: 'transfer_due' as const })),
      ...refused.map((row) => ({ ...row, kind: 'refund_refused' as const })),
      ...outside.map((row) => ({ ...row, kind: 'refunded_outside' as const })),
      ...unconfirmed.map(({ createdAt, ...row }) => ({
        ...row,
        since: new Date(createdAt.getTime() + UNCONFIRMED_AFTER_MS),
        kind: 'refund_unconfirmed' as const,
      })),
    ];
  }

  /**
   * Orders with excess money not given back yet (#493). The shop returns it itself; once that is
   * refused, it is in `needingStaff` instead.
   */
  async orderIdsWithExcess(): Promise<string[]> {
    const other = alias(refunds, 'other');
    const rows = await this.db
      .selectDistinct({ orderId: payments.orderId })
      .from(payments)
      .where(
        and(
          isNotNull(payments.excessReason),
          notExists(this.refundOf(other, payments.id, eq(other.status, 'succeeded'))),
          or(
            exists(this.refundOf(other, payments.id, ne(other.status, 'failed'))),
            notExists(this.refundOf(other, payments.id, eq(other.status, 'failed'))),
          ),
        ),
      );
    return rows.map((row) => row.orderId);
  }

  /**
   * Whether any of these orders has excess money the customer has not got back, a refused refund
   * included (#597). An order's own refund shows in its status instead.
   */
  async owesExcess(orderIds: readonly string[], tx: Transaction): Promise<boolean> {
    if (orderIds.length === 0) return false;
    const other = alias(refunds, 'other');
    const owed = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          inArray(payments.orderId, [...orderIds]),
          isNotNull(payments.excessReason),
          notExists(this.refundOf(other, payments.id, eq(other.status, 'succeeded'))),
        ),
      )
      .limit(1);
    return owed.length > 0;
  }

  private refundOf(other: OtherRefund, paymentId: AnyPgColumn, condition: SQL) {
    return this.db
      .select({ found: sql`1` })
      .from(other)
      .where(and(eq(other.paymentId, paymentId), condition));
  }

  /** An order's refunds for the staff view, oldest first, failed ones included (#257). */
  async refundsForOrder(orderId: string): Promise<OrderRefund[]> {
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
   * How the money of a refunded order went back: the refund of the payment that paid it, also one
   * made in the provider's cabinet (#472 T5), never that of an excess payment.
   */
  async refundOfOrderPayment(orderId: string): Promise<Pick<Refund, 'amount' | 'method'> | null> {
    // At most one: an order has one counted payment, and a payment one refund that is not failed.
    const [refund] = await this.db
      .select({ amount: refunds.amount, method: refunds.method })
      .from(refunds)
      .innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(
        and(
          eq(refunds.orderId, orderId),
          eq(refunds.status, 'succeeded'),
          isNull(payments.excessReason),
        ),
      );
    return refund ?? null;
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
    // LiqPay said `reversed` when it took the refund, so a status saying that confirms nothing.
    if (refund.status === 'processing' && refund.failureReason === FROM_FUTURE_INCOME) {
      return 'processing';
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
    // Only one run at a time may go to the provider for a pending refund: a stalled job's re-run
    // or the hourly catch-up could otherwise send it twice, and the second one's refusal would
    // fail a refund the first got through. The claim is a conditional update, not a row lock
    // held across the HTTP calls; it lapses after `CLAIM_MS` if its run dies.
    if (refund.status === 'pending' && !(await this.claim(refund.id))) {
      this.logger.log({ refundId }, 'Refund already being sent by another run');
      return 'in_flight';
    }
    const status = { providerRef: payment.providerRef, expiresAt: payment.expiresAt };
    let refusal: string;
    try {
      // Already reversed (an earlier attempt whose answer was lost, or by hand): just settle.
      const current = await client.fetchStatus(status);
      if (current?.status === 'reversed') return await this.returned(refund.id, current);
      const earlier = requestState(current, refund.id);
      if (earlier === 'failed') {
        // Accepted at first and refused by the bank later (#423), or the refusal never reached us.
        await this.fail(refund, 'failure');
        return 'failed';
      }
      if (refund.status === 'processing') return 'processing';
      // It got through and the answer was lost: sending it again would only be refused (#472 T7).
      if (earlier !== undefined) return await this.markProcessing(refund.id, null);
      const result = await this.sendRefund(client, payment.providerRef, refund);
      if (result.status === 'succeeded') {
        await this.db.transaction((tx) => this.settle(refund.id, result.modifiedAt, tx));
        return 'succeeded';
      }
      if (result.fromFutureIncome === true) return await this.waitForIncome(refund.id);
      if (result.status === 'processing') {
        return await this.markProcessing(refund.id, result.modifiedAt);
      }
      refusal = result.failureReason ?? 'refused';
      // The provider may refuse because the payment is already reversed (by an earlier run of
      // this refund, or by hand): then the money went back, and the refund is settled, not failed.
      const after = await client.fetchStatus(status);
      if (after?.status === 'reversed') return await this.returned(refund.id, after);
      const own = requestState(after, refund.id);
      if (own === 'processing' || own === 'succeeded') {
        return await this.markProcessing(refund.id, null);
      }
    } catch (error) {
      if (refund.status === 'pending') await this.release(refund.id);
      if (error instanceof PaymentProviderError && !error.retryable) {
        // A status check the provider refused says nothing about the refund: ask again later.
        this.logger.error({ refundId, err: error }, 'Provider refused a refund status check');
        // Not for ever: after a day of refusals a person has to see to it, as after a refused refund.
        if (refund.status === 'pending' && (await this.waitedADay(refund.paymentId))) {
          await this.fail(refund, error.message);
          return 'failed';
        }
      } else {
        this.logger.warn(
          { refundId, err: error },
          'Refund not sent yet: the provider did not answer',
        );
      }
      return 'retry';
    }
    await this.fail(refund, refusal);
    return 'failed';
  }

  /** Whether this payment's money has waited a day to go back, counted from its first refund. */
  private async waitedADay(paymentId: string): Promise<boolean> {
    const [early] = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.paymentId, paymentId),
          lt(refunds.createdAt, new Date(Date.now() - AFTER_FAILURE_MS)),
        ),
      )
      .limit(1);
    return early !== undefined;
  }

  /** The provider's status says the payment went back: done, unless it says "from later income". */
  private async returned(
    refundId: string,
    update: ProviderUpdate,
  ): Promise<'succeeded' | 'processing'> {
    if (update.fromFutureIncome === true) return this.waitForIncome(refundId);
    await this.db.transaction((tx) => this.settle(refundId, update.modifiedAt, tx));
    return 'succeeded';
  }

  /**
   * LiqPay has the refund and pays it from the shop's next payments (#472 T6): it stays
   * `processing`, and staff are told once. A callback that already settled it wins. `from` is the
   * statuses it may leave, as for `settle`.
   */
  private async waitForIncome(
    refundId: string,
    tx?: Transaction,
    from: readonly RefundStatus[] = ['pending', 'processing'],
  ): Promise<'processing'> {
    if (tx === undefined) {
      return this.db.transaction((own) => this.waitForIncome(refundId, own));
    }
    const [waiting] = await tx
      .update(refunds)
      .set({ status: 'processing', failureReason: FROM_FUTURE_INCOME, lastCheckedAt: sql`now()` })
      .where(
        and(
          eq(refunds.id, refundId),
          inArray(refunds.status, [...from]),
          sql`${refunds.failureReason} IS DISTINCT FROM ${FROM_FUTURE_INCOME}`,
        ),
      )
      .returning();
    if (waiting !== undefined) await this.tellWaitingForIncome(waiting, false, tx);
    return 'processing';
  }

  /** The provider has the refund; reconciliation waits for the payment to read `reversed`. */
  private async markProcessing(refundId: string, modifiedAt: Date | null): Promise<'processing'> {
    await this.db
      .update(refunds)
      .set({ status: 'processing', providerModifiedAt: modifiedAt, lastCheckedAt: sql`now()` })
      .where(and(eq(refunds.id, refundId), eq(refunds.status, 'pending')));
    return 'processing';
  }

  /**
   * Calls the provider's refund. A refusal (a non-retryable error) comes back as a `failed`
   * result, so the caller re-checks the payment before failing the refund.
   */
  private async sendRefund(
    client: PaymentProvider,
    providerRef: string,
    refund: Refund,
  ): Promise<RefundResult> {
    try {
      return await client.refund({ providerRef, amount: refund.amount }, refund.id);
    } catch (error) {
      if (error instanceof PaymentProviderError && !error.retryable) {
        return { status: 'failed', modifiedAt: null, failureReason: error.message };
      }
      throw error;
    }
  }

  /**
   * Takes a pending refund for one run at the provider: true when this run got it. Stored in
   * `last_checked_at` (when we last went to the provider about the refund), so no other run
   * sends it until the claim is released or lapses.
   */
  private async claim(refundId: string): Promise<boolean> {
    const [claimed] = await this.db
      .update(refunds)
      .set({ lastCheckedAt: sql`now()` })
      .where(
        and(
          eq(refunds.id, refundId),
          eq(refunds.status, 'pending'),
          or(
            isNull(refunds.lastCheckedAt),
            lt(refunds.lastCheckedAt, sql`now() - make_interval(secs => ${CLAIM_MS / 1000})`),
          ),
        ),
      )
      .returning({ id: refunds.id });
    return claimed !== undefined;
  }

  /** Frees a pending refund's claim when the provider did not answer, so a retry can send it. */
  private async release(refundId: string): Promise<void> {
    await this.db
      .update(refunds)
      .set({ lastCheckedAt: null })
      .where(and(eq(refunds.id, refundId), eq(refunds.status, 'pending')));
  }

  /**
   * A `reversed` update for a payment (`PaymentsService.applyUpdate`, in its transaction): it
   * confirms our open refund, or our latest refund if the provider refused it, or records one
   * made outside the shop (`manual`, staff alerted). With `fromFutureIncome` the customer has
   * nothing yet, so whichever refund it is waits as `processing` until LiqPay confirms it.
   */
  async onReversed(
    payment: { id: string; orderId: string; amount: number; currency: string },
    modifiedAt: Date,
    tx: Transaction,
    fromFutureIncome = false,
  ): Promise<void> {
    const [open] = await tx
      .select()
      .from(refunds)
      .where(
        and(eq(refunds.paymentId, payment.id), inArray(refunds.status, ['pending', 'processing'])),
      )
      .for('update');
    if (open?.method === 'provider') {
      if (fromFutureIncome) await this.waitForIncome(open.id, tx);
      else await this.settle(open.id, modifiedAt, tx);
      return;
    }
    if (open !== undefined) {
      // The card refund went through while staff were to send a transfer (#472 T1): the transfer
      // is called off, and the refused card refund below is the one that succeeded.
      await tx
        .update(refunds)
        .set({ status: 'failed', failureReason: 'returned_to_card' })
        .where(eq(refunds.id, open.id));
      await this.tellReturnedToCard(open, 'waiting', tx);
      this.logger.error(
        { refundId: open.id, orderId: open.orderId },
        'Money returned to the card while a bank transfer was waiting',
      );
    }
    const [done] = await tx
      .select()
      .from(refunds)
      .where(and(eq(refunds.paymentId, payment.id), eq(refunds.status, 'succeeded')));
    if (done !== undefined) {
      if (done.method === 'bank_transfer') {
        await this.tellReturnedToCard(done, 'recorded', tx);
        this.logger.error(
          { refundId: done.id, orderId: payment.orderId },
          'Money returned twice: by bank transfer and to the card',
        );
      }
      return;
    }
    // Our latest refund of this payment was refused, yet the money went back (the refusal came
    // while an earlier send was still going through, or staff refunded it by hand after it): that
    // refund is settled, so an order refund completes the order. A `manual` row instead would
    // leave the order in `refund_pending` for good, since it blocks any new refund.
    const [latest] = await tx
      .select()
      .from(refunds)
      .where(and(eq(refunds.paymentId, payment.id), eq(refunds.method, 'provider')))
      .orderBy(desc(refunds.createdAt), desc(refunds.id))
      .limit(1)
      .for('update');
    if (latest?.status === 'failed') {
      this.logger.warn(
        { refundId: latest.id, orderId: latest.orderId, failureReason: latest.failureReason },
        'Refused refund confirmed by a reversal',
      );
      if (fromFutureIncome) await this.waitForIncome(latest.id, tx, ['failed']);
      else await this.settle(latest.id, modifiedAt, tx, ['failed']);
      return;
    }
    const [manual] = await tx
      .insert(refunds)
      .values({
        paymentId: payment.id,
        orderId: payment.orderId,
        reason: 'manual',
        method: 'provider',
        amount: payment.amount,
        currency: payment.currency,
        ...(fromFutureIncome
          ? { status: 'processing', failureReason: FROM_FUTURE_INCOME, lastCheckedAt: sql`now()` }
          : { status: 'succeeded', providerModifiedAt: modifiedAt }),
      })
      .onConflictDoNothing()
      .returning();
    if (manual === undefined) return;
    if (fromFutureIncome) await this.tellWaitingForIncome(manual, false, tx);
    else await this.tellSucceeded(manual, tx);
    // ADR 0022: the order is left alone; staff decide whether to cancel it.
    this.logger.error(
      { paymentId: payment.id, orderId: payment.orderId, refundId: manual.id },
      'Payment refunded outside the shop',
    );
  }

  /**
   * Asks the providers about processing refunds (the reconciliation job, every 5 minutes): each
   * every 5 minutes in its first hour, then hourly; after 14 days unconfirmed it is reported and
   * asked daily. Starts no check after `budgetMs`, but always makes one. Returns how many it settled.
   */
  async reconcile(now: Date = new Date(), budgetMs: number = BUDGET_MS): Promise<number> {
    const deadline = Date.now() + budgetMs;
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
    for (const [index, refund] of due.entries()) {
      if (index > 0 && Date.now() >= deadline) break;
      if (now.getTime() - refund.createdAt.getTime() > UNCONFIRMED_AFTER_MS) {
        this.logger.error(
          { refundId: refund.id, orderId: refund.orderId },
          'Refund unconfirmed for 14 days',
        );
        if (refund.failureReason === FROM_FUTURE_INCOME) await this.remindOfIncome(refund, now);
      }
      const outcome = await this.process(refund.id);
      if (outcome === 'succeeded') settled += 1;
      else {
        await this.db.update(refunds).set({ lastCheckedAt: now }).where(eq(refunds.id, refund.id));
      }
    }
    return settled;
  }

  /** 14 days without LiqPay's confirmation: from now on staff can confirm it. Told once. */
  private async remindOfIncome(refund: Refund, now: Date): Promise<void> {
    const overdueAt = new Date(refund.createdAt.getTime() + UNCONFIRMED_AFTER_MS);
    await this.db.transaction(async (tx) => {
      const [first] = await tx
        .update(refunds)
        .set({ lastCheckedAt: now })
        .where(
          and(
            eq(refunds.id, refund.id),
            eq(refunds.status, 'processing'),
            lt(refunds.lastCheckedAt, overdueAt),
          ),
        )
        .returning({ id: refunds.id });
      if (first !== undefined) await this.tellWaitingForIncome(refund, true, tx);
    });
  }

  /**
   * Refunds for orders already in `refund_pending` without one (decision 2): the catch-up job,
   * hourly. Covers orders that entered it before refunds existed, and any event missed later.
   * Excess payments not given back are covered the same way (#424). Only sending the stuck ones
   * waits for a provider, so only that part keeps to `budgetMs`, after at least one.
   */
  async requestMissing(
    now: Date = new Date(),
    budgetMs: number = BUDGET_MS,
  ): Promise<{ created: number; resent: number }> {
    let created = 0;
    for (const orderId of await this.orders.idsInStatus('refund_pending', CATCH_UP_BATCH)) {
      // A provider that refused is asked again once a day, not hourly (#257, Q5).
      if (await this.failedRecently(orderId, now)) continue;
      if (await this.requestForOrder(orderId)) created += 1;
    }
    for (const orderId of await this.refusedLateReturns(now)) {
      if (await this.requestForOrder(orderId)) created += 1;
    }
    for (const paymentId of await this.excessToRefund(now)) {
      if (await this.requestForExcess(paymentId)) created += 1;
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
      // Each try moves `updated_at`, so the ones left out this time come first next time.
      .orderBy(asc(refunds.updatedAt), asc(refunds.id))
      .limit(CATCH_UP_BATCH);
    const deadline = Date.now() + budgetMs;
    let resent = 0;
    for (const [index, { id }] of stuck.entries()) {
      if (index > 0 && Date.now() >= deadline) break;
      const outcome = await this.process(id);
      if (outcome !== 'retry' && outcome !== 'in_flight') resent += 1;
    }
    return { created, resent };
  }

  /**
   * Orders whose card refund was refused over a day ago with no other one since. Those still in
   * `refund_pending` were asked for above; what is left are late returns of completed orders.
   */
  private async refusedLateReturns(now: Date): Promise<string[]> {
    const other = alias(refunds, 'other');
    const rows = await this.db
      .selectDistinct({ orderId: refunds.orderId })
      .from(refunds)
      .where(
        and(
          eq(refunds.reason, 'order'),
          eq(refunds.status, 'failed'),
          notExists(
            this.db
              .select({ id: other.id })
              .from(other)
              .where(
                and(
                  eq(other.paymentId, refunds.paymentId),
                  or(
                    ne(other.status, 'failed'),
                    gt(other.updatedAt, new Date(now.getTime() - AFTER_FAILURE_MS)),
                  ),
                ),
              ),
          ),
        ),
      )
      .limit(CATCH_UP_BATCH);
    return rows.map((row) => row.orderId);
  }

  /**
   * Excess card payments whose money is not on its way back: never asked for (a missed event), or
   * last refused over a day ago.
   */
  private async excessToRefund(now: Date): Promise<string[]> {
    const rows = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          isNotNull(payments.excessReason),
          eq(payments.method, 'card'),
          notExists(
            this.db
              .select({ id: refunds.id })
              .from(refunds)
              .where(
                and(
                  eq(refunds.paymentId, payments.id),
                  or(
                    ne(refunds.status, 'failed'),
                    gt(refunds.updatedAt, new Date(now.getTime() - AFTER_FAILURE_MS)),
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(payments.id))
      .limit(CATCH_UP_BATCH);
    return rows.map((row) => row.id);
  }

  /**
   * Whether the order's own latest refund failed within the last day. An excess payment's refund
   * does not count: refused every day, it would hold up the order's for good (#424).
   */
  private async failedRecently(orderId: string, now: Date): Promise<boolean> {
    const [latest] = await this.db
      .select({ status: refunds.status, updatedAt: refunds.updatedAt })
      .from(refunds)
      .where(and(eq(refunds.orderId, orderId), eq(refunds.reason, 'order')))
      .orderBy(desc(refunds.createdAt), desc(refunds.id))
      .limit(1);
    return (
      latest?.status === 'failed' && now.getTime() - latest.updatedAt.getTime() < AFTER_FAILURE_MS
    );
  }

  /**
   * `succeeded`, with the order's `refund_completed` and `refund.succeeded`, once. `from` is the
   * statuses it may leave: an open refund's, or `failed` when a reversal confirms a refused one.
   */
  private async settle(
    refundId: string,
    modifiedAt: Date | null,
    tx: Transaction,
    from: readonly RefundStatus[] = ['pending', 'processing'],
  ): Promise<void> {
    const [refund] = await tx
      .update(refunds)
      .set({ status: 'succeeded', providerModifiedAt: modifiedAt, failureReason: null })
      .where(and(eq(refunds.id, refundId), inArray(refunds.status, [...from])))
      .returning();
    if (refund === undefined) return;
    if (refund.reason === 'order') {
      const result = await this.orders.applyEvent(
        refund.orderId,
        { type: 'refund_completed', actor: 'system' },
        null,
        tx,
      );
      // A late return leaves its order `completed` (#472 T9).
      const late =
        !result.ok && result.error.kind !== 'not_found' && result.error.status === 'completed';
      if (!result.ok && !late) {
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

  /** Staff may be about to send the transfer, or the customer has the money twice (#484 X3). */
  private async tellReturnedToCard(
    transfer: Refund,
    state: 'waiting' | 'recorded',
    tx: Transaction,
  ): Promise<void> {
    await this.outbox.write(
      refundReturnedToCard,
      {
        aggregateType: 'refund',
        aggregateId: transfer.id,
        payload: {
          refundId: transfer.id,
          orderId: transfer.orderId,
          paymentId: transfer.paymentId,
          reason: transfer.reason,
          transfer: state,
        },
      },
      tx,
    );
  }

  /** Staff should know why the order still says "refund pending" (#472 T6). */
  private async tellWaitingForIncome(
    refund: Refund,
    overdue: boolean,
    tx: Transaction,
  ): Promise<void> {
    await this.outbox.write(
      refundWaitingForIncome,
      {
        aggregateType: 'refund',
        aggregateId: refund.id,
        payload: {
          refundId: refund.id,
          orderId: refund.orderId,
          paymentId: refund.paymentId,
          reason: refund.reason,
          overdue,
        },
      },
      tx,
    );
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
