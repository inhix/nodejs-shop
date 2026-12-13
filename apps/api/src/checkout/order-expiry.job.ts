import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';

const MINUTE_MS = 60 * 1000;

/** Orders read per query; a run pages through all of them. */
export const EXPIRY_BATCH = 100;

/**
 * An order whose customer is still paying at the deadline (e.g. on the 3-D Secure page) waits
 * this much longer (#173, decision 2). A success after that becomes `excess` and is refunded.
 */
export const EXPIRY_GRACE_MS = 15 * MINUTE_MS;

/**
 * How long one run may keep starting expiries (#228, B2): a deploy stops the worker after at
 * most 120 s (Fargate's limit). The next run, a minute later, continues: the job is a catch-up.
 */
export const EXPIRY_BUDGET_MS = MINUTE_MS;

/**
 * Cancels card orders left unpaid past `payment_due_at` and releases their stock (ADR 0011,
 * docs/architecture.md "Reservation expiry"; #173). In checkout, because it needs orders,
 * inventory and payments together. Each order is its own transaction: `reservation_expired`
 * by compare-and-set, then the release. A payment webhook and this job cannot both win: the
 * order machine accepts only the first. Catches up by itself after an outage.
 */
@Injectable()
export class OrderExpiryJob implements JobHandler<Record<string, never>> {
  readonly queue = 'orders';
  readonly name = 'orders.expire_unpaid';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: MINUTE_MS };

  private readonly logger = new Logger(OrderExpiryJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async handle(): Promise<void> {
    await this.run(new Date(), EXPIRY_BUDGET_MS);
  }

  /**
   * Expires what is due at `now`, until `budgetMs` has passed (after at least one order); the
   * next run continues with what is left, earliest deadline first.
   */
  async run(now: Date, budgetMs: number): Promise<void> {
    // One cut-off for the run: orders due meanwhile wait for the next one.
    const deadline = Date.now() + budgetMs;
    let stopped = false;
    let expired = 0;
    let waiting = 0;
    let failed = 0;
    let after: { dueAt: Date; id: string } | undefined;
    pages: for (;;) {
      const due = await this.orders.unpaidPastDue(now, EXPIRY_BATCH, after);
      for (const order of due) {
        if (expired + waiting + failed > 0 && Date.now() >= deadline) {
          stopped = true;
          break pages;
        }
        try {
          if (await this.expire(order.id, order.dueAt, now)) expired += 1;
          else waiting += 1;
        } catch (error) {
          // One order that cannot be expired now (a lock timeout, say) must not hold every
          // later one until a retry (#198 L9). The next run, a minute later, tries it again.
          failed += 1;
          this.logger.warn({ err: error, orderId: order.id }, 'Could not expire an order');
        }
      }
      const last = due.at(-1);
      if (last === undefined || due.length < EXPIRY_BATCH) break;
      after = last;
    }
    if (expired + waiting + failed > 0) {
      // `stopped`: out of time; the next run continues (#228, B2).
      this.logger.log({ expired, waiting, failed, stopped }, 'Expired unpaid card orders');
    }
  }

  /** True when the order is now cancelled; false when it waits or was paid meanwhile. */
  private expire(orderId: string, dueAt: Date, now: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // Takes turns with a payment attempt being started for this order.
      await this.payments.lockOrderPayments(orderId, tx);
      const inGrace = now.getTime() < dueAt.getTime() + EXPIRY_GRACE_MS;
      if (inGrace && (await this.payments.hasAttemptInProgress(orderId, tx))) return false;
      const result = await this.orders.applyEvent(
        orderId,
        { type: 'reservation_expired', actor: 'system' },
        null,
        tx,
      );
      // Paid (or cancelled) since the query: the other side won, nothing to release.
      if (!result.ok) return false;
      await this.inventory.release(orderId, tx);
      return true;
    });
  }
}
