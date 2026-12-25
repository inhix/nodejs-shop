import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { PendingPaymentStates } from '../orders/order-payment-state.js';
import { payments, refunds, RETIRE_REASONS } from './payments.schema.js';

/**
 * Failures that are not the customer's card: attempts we retired, a provider that could not
 * create the page, an attempt that never got one.
 */
const NOT_THE_CARD: ReadonlySet<string> = new Set([
  ...RETIRE_REASONS,
  'provider_unavailable',
  'no_invoice',
]);

/**
 * The latest card attempt of an order waiting for payment, as the customer sees it (#295):
 * at the bank (`in_progress`), declined (they may try again), or not started (no attempt, an
 * open page, an expired one, or one we retired ourselves).
 */
@Injectable()
export class PaymentStatesReader implements PendingPaymentStates {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async stateOf(orderId: string): Promise<'not_started' | 'in_progress' | 'declined'> {
    const [latest] = await this.db
      .select({ status: payments.status, failureReason: payments.failureReason })
      .from(payments)
      // Only an order waiting for payment asks; `returnedMoney` tells a cancelled one's.
      .where(eq(payments.orderId, orderId))
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(1);
    if (latest?.status === 'processing') return 'in_progress';
    if (latest?.status === 'failed' && !NOT_THE_CARD.has(latest.failureReason ?? '')) {
      return 'declined';
    }
    return 'not_started';
  }

  /**
   * Money taken for a cancelled order goes back by itself (ADR 0019), a refused refund once a day
   * again (#424), so it is on its way until a refund of every payment succeeded.
   */
  async returnedMoney(orderId: string): Promise<'refund_pending' | 'refunded' | null> {
    const taken = await this.db
      .select({ refundId: refunds.id })
      .from(payments)
      .leftJoin(refunds, and(eq(refunds.paymentId, payments.id), eq(refunds.status, 'succeeded')))
      .where(and(eq(payments.orderId, orderId), eq(payments.status, 'succeeded')));
    if (taken.length === 0) return null;
    return taken.every((payment) => payment.refundId !== null) ? 'refunded' : 'refund_pending';
  }
}
