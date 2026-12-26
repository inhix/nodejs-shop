import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CardPaymentProvider } from '@shop/contracts';
import { gte, sql } from 'drizzle-orm';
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
import { payoutChecks } from './payments.schema.js';
import { PaymentsService } from './payments.service.js';

const HOUR_MS = 60 * 60 * 1000;
/** How many days back a run looks for days nobody checked. */
const CATCH_UP_DAYS = 7;
/** Differences listed in one alert; `total` counts them all. */
const MAX_LISTED = 50;

/**
 * The daily payout check (#297, Phase 3 review S1): each provider's successful payments for the
 * previous Kyiv day against the ones we marked paid. Differences go to staff as one alert per
 * provider. A provider that does not answer fails the run before anything is written, and all
 * alerts are written together, so the retry cannot alert twice; out of retries, the job-failure alert says so (#295).
 * Days of the last week that no run checked are checked too (#581).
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
    for (const at of await this.unchecked(dueAt ?? new Date())) await this.check(at);
  }

  /**
   * A time for `check` per day still to be checked: the one before `due` first, so an older one
   * that keeps failing never holds it up. Days before the first check ever are not made up for.
   */
  private async unchecked(due: Date): Promise<Date[]> {
    const times = Array.from(
      { length: CATCH_UP_DAYS },
      (_, days) => new Date(due.getTime() - days * 24 * HOUR_MS),
    );
    const oldest = previousKyivDay(times.at(-1) ?? due).label;
    const [first] = await this.db
      .select({ day: sql<string | null>`min(${payoutChecks.day})::text` })
      .from(payoutChecks);
    const rows = await this.db
      .select({ day: payoutChecks.day })
      .from(payoutChecks)
      .where(gte(payoutChecks.day, oldest));
    const done = new Set(rows.map((row) => row.day));
    const since = first?.day ?? null;
    return times.filter((at, index) => {
      const { label } = previousKyivDay(at);
      return !done.has(label) && (index === 0 || (since !== null && label > since));
    });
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
      await tx.insert(payoutChecks).values({ day: day.label }).onConflictDoNothing();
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
