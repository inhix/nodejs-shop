import { Inject, Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { PendingPaymentStates } from '../orders/order-payment-state.js';
import { payments, RETIRE_REASONS } from './payments.schema.js';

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
      // Only an order waiting for payment asks; excess payments exist only on paid or closed ones.
      .where(eq(payments.orderId, orderId))
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(1);
    if (latest?.status === 'processing') return 'in_progress';
    if (latest?.status === 'failed' && !NOT_THE_CARD.has(latest.failureReason ?? '')) {
      return 'declined';
    }
    return 'not_started';
  }
}
