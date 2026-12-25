import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CardPaymentProvider } from '@shop/contracts';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { JobContext, JobHandler } from '../platform/queue/job-handler.js';
import { PAYMENT_PROVIDERS } from './payment-provider.js';
import type { PaymentProviders } from './payment-provider.js';
import { comparePayouts, previousKyivDay } from './payout-check.js';
import type { PayoutEntry, PayoutMismatch } from './payout-check.js';
import { payoutMismatch } from './payments.events.js';
import type { PayoutMismatchPayload } from './payments.events.js';
import { PaymentsService } from './payments.service.js';

const HOUR_MS = 60 * 60 * 1000;
/** Differences listed in one alert; `total` counts them all. */
const MAX_LISTED = 50;

/**
 * The daily payout check (#297, Phase 3 review S1): each provider's successful payments for the
 * previous Kyiv day against the ones we marked paid. Differences go to staff as one alert per
 * provider. A provider that does not answer fails the run before anything is written, and all
 * alerts are written together, so the retry cannot alert twice; out of retries, the job-failure alert says so (#295).
 */
@Injectable()
export class PayoutCheckJob implements JobHandler<Record<string, never>> {
  readonly queue = 'payments';
  readonly name = 'payments.check_payouts';
  readonly schema = z.object({}).strict();
  /** Early enough to be read in the morning, late enough for the providers to settle. */
  readonly schedule = { pattern: '0 6 * * *', tz: 'Europe/Kyiv' };

  private readonly logger = new Logger(PayoutCheckJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProviders,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The day before it was due: run again days later, it still checks that day. */
  async handle(_data: Record<string, never>, { dueAt }: JobContext): Promise<void> {
    await this.check(dueAt ?? new Date());
  }

  /** Checks the Kyiv day before `now`; returns the differences found, per provider. */
  async check(now: Date): Promise<Map<string, PayoutMismatch[]>> {
    const day = previousKyivDay(now);
    const wide = {
      from: new Date(day.from.getTime() - HOUR_MS),
      to: new Date(day.to.getTime() + HOUR_MS),
    };
    // Everything is read first: a provider that fails stops the run before any alert is written.
    const results = new Map<CardPaymentProvider, PayoutMismatch[]>();
    for (const [name, client] of this.providers) {
      const [settled, ours] = await Promise.all([
        client.settledPayments(wide.from, wide.to),
        this.payments.settledForPayout(name, wide.from, wide.to),
      ]);
      const provider: PayoutEntry[] = settled
        .filter((entry) => !entry.refunded)
        .map(({ paymentId, amount, at }) => ({ paymentId, amount, at }));
      const returned = new Set(settled.filter((e) => e.refunded).map((e) => e.paymentId));
      // A refund under way here may already be done there, e.g. LiqPay's from later payments.
      const counted = ours.filter((entry) => !entry.refunding || !returned.has(entry.paymentId));
      results.set(name, comparePayouts(day, provider, counted));
    }
    const alerts: PayoutMismatchPayload[] = [];
    for (const [name, mismatches] of results) {
      this.logger.log(
        { provider: name, day: day.label, mismatches: mismatches.length },
        'Payouts checked',
      );
      if (mismatches.length === 0) continue;
      const listed = mismatches.slice(0, MAX_LISTED);
      const orderOf = await this.payments.ordersOfPayments(listed.map((m) => m.paymentId));
      const numbers = await this.orders.numbersFor([...new Set(orderOf.values())]);
      this.logger.error(
        {
          provider: name,
          day: day.label,
          mismatches: mismatches.length,
          // The alert has no room for these: the developer reads them here (IDs and sums only).
          unlisted: mismatches.slice(MAX_LISTED),
        },
        'Payouts differ',
      );
      alerts.push({
        provider: name,
        day: day.label,
        total: mismatches.length,
        mismatches: listed.map((mismatch) => {
          const orderId = orderOf.get(mismatch.paymentId);
          return {
            ...mismatch,
            paymentId: mismatch.paymentId.slice(0, 100),
            orderNumber: orderId === undefined ? null : (numbers.get(orderId) ?? null),
          };
        }),
      });
    }
    // All or none: a run that fails half-way is repeated, and would tell staff twice (#423 M14).
    await this.db.transaction(async (tx) => {
      for (const payload of alerts) {
        await this.outbox.write(
          payoutMismatch,
          { aggregateType: 'payout_check', aggregateId: randomUUID(), payload },
          tx,
        );
      }
    });
    return results;
  }
}
