import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, lt, ne } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { FISCAL_PROVIDER, FiscalProviderError, NO_ANSWER } from './fiscal-provider.js';
import type { FiscalProvider } from './fiscal-provider.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';
import { fiscalReceiptsOverdue, MAX_OVERDUE_LISTED } from './fiscalization.events.js';
import { fiscalReceipts } from './fiscalization.schema.js';

const HOUR_MS = 60 * 60 * 1000;
/** Younger receipts are left to their own jobs. */
const LEAVE_TO_JOBS_MS = HOUR_MS;
/** Their own jobs have given up by now (5 h 41 min): the morning report lists them. */
const OVERDUE_MS = 6 * HOUR_MS;
/** How long the shop tries (#472, Q2). */
const KEEP_TRYING_MS = 3 * 24 * HOUR_MS;
/** How old a refund may be whose return receipt was never started: it waited for its sale's. */
const RETURNS_WITHIN_MS = 30 * 24 * HOUR_MS;

type ReceiptRow = typeof fiscalReceipts.$inferSelect;

/** What one pass came to. */
interface Pass {
  /** Why a receipt is still missing, by its payment or refund ID. */
  readonly reasons: ReadonlyMap<string, string>;
  /** Why the pass ended early: the register can issue nothing now. */
  readonly stopped: string | null;
  /** Those refused because of the register, not the receipt, by their payment or refund ID. */
  readonly registerRefused: ReadonlySet<string>;
}

/**
 * Receipts still missing after their own jobs gave up, or whose job never ran (#472 T3): sales by
 * card, excess ones included, and returns. Every one goes through `FiscalReceiptsService`, so under
 * the same receipt ID as before: never a second receipt. COD sale receipts are not issued here;
 * `CodReceiptsService.recordLate` looks for them.
 */
@Injectable()
export class MissingReceiptsService {
  private readonly logger = new Logger(MissingReceiptsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider | undefined,
    @Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The hourly pass: everything missing for less than 3 days. */
  async issueMissing(now: Date = new Date()): Promise<void> {
    if (this.provider === undefined) return;
    await this.pass(this.provider, now, new Date(now.getTime() - KEEP_TRYING_MS));
  }

  /**
   * The morning report: one more pass, then one alert to staff with every receipt still missing.
   * Those older than 3 days are given up (`failed`), and staff issue them by hand. Only this pass
   * touches them, so the hourly one never sends a receipt that is being given up. Returns how many
   * are missing.
   */
  async report(now: Date = new Date()): Promise<number> {
    if (this.provider === undefined) return 0;
    const pass = await this.pass(this.provider, now, new Date(0));
    const overdue = await this.pendingRows(new Date(0), new Date(now.getTime() - OVERDUE_MS));
    if (overdue.length === 0) return 0;
    // The oldest first, so whatever is given up is always listed.
    const listed = overdue.slice(0, MAX_OVERDUE_LISTED);
    const givenUp = new Set<string>();
    for (const row of listed) {
      const lapsed = now.getTime() - row.createdAt.getTime() >= KEEP_TRYING_MS;
      if (lapsed && (await this.mayGiveUp(this.provider, pass, row))) givenUp.add(row.id);
    }
    const numbers = await this.orders.numbersFor([...new Set(listed.map((row) => row.orderId))]);
    const reasonOf = (row: ReceiptRow) =>
      (pass.reasons.get(sourceOf(row)) ?? pass.stopped ?? 'not_issued').slice(0, 200);
    await this.db.transaction(async (tx) => {
      for (const row of listed) {
        if (!givenUp.has(row.id)) continue;
        // No `fiscal_receipt.failed`: the event below tells staff about all of them at once.
        await tx
          .update(fiscalReceipts)
          .set({ status: 'failed', failureReason: reasonOf(row) })
          .where(and(eq(fiscalReceipts.id, row.id), eq(fiscalReceipts.status, 'pending')));
      }
      await this.outbox.write(
        fiscalReceiptsOverdue,
        {
          aggregateType: 'receipt_report',
          aggregateId: randomUUID(),
          payload: {
            total: overdue.length,
            receipts: listed.map((row) => ({
              orderNumber: numbers.get(row.orderId) ?? null,
              kind: row.kind,
              reason: reasonOf(row),
              givenUp: givenUp.has(row.id),
            })),
          },
        },
        tx,
      );
    });
    this.logger.error(
      { missing: overdue.length, givenUp: [...givenUp] },
      'Fiscal receipts still missing',
    );
    return overdue.length;
  }

  /**
   * Staff may issue a receipt by hand only when the register surely does not have it. While the
   * register issues nothing at all, or its own trouble is why this one was refused, staff cannot
   * either, so the shop goes on trying.
   */
  private async mayGiveUp(provider: FiscalProvider, pass: Pass, row: ReceiptRow): Promise<boolean> {
    const receiptId = row.id;
    if (pass.stopped !== null || pass.registerRefused.has(sourceOf(row))) return false;
    try {
      return (await provider.receiptOutcome(receiptId)).status === 'not_found';
    } catch (error) {
      this.logger.warn({ receiptId, err: error }, 'Missing receipt cannot be read back');
      return false;
    }
  }

  /** Tries every receipt missing since `since` once: sales first, a return follows its sale. */
  private async pass(provider: FiscalProvider, now: Date, since: Date): Promise<Pass> {
    const until = new Date(now.getTime() - LEAVE_TO_JOBS_MS);
    const pending = await this.pendingRows(since, until);
    const reasons = new Map<string, string>();
    const registerRefused = new Set<string>();

    const sales = [
      ...pending.flatMap((row) => row.paymentId ?? []),
      ...(await this.salesWithoutRow(new Date(now.getTime() - KEEP_TRYING_MS), until)),
    ];
    const stopped = await this.tryAll(provider, sales, { reasons, registerRefused }, (id) =>
      this.receipts.issueSale(id),
    );
    if (stopped !== null) return { reasons, registerRefused, stopped };

    // Read only now: a return whose sale receipt has just been settled is due too.
    const returns = [
      ...pending.flatMap((row) => row.refundId ?? []),
      ...(await this.returnsWithoutRow(new Date(now.getTime() - RETURNS_WITHIN_MS), until)),
    ];
    return {
      reasons,
      registerRefused,
      stopped: await this.tryAll(provider, returns, { reasons, registerRefused }, (id) =>
        this.receipts.issueReturn(id),
      ),
    };
  }

  /** Issues each once and notes why one is still missing. Returns why it stopped early, or null. */
  private async tryAll(
    provider: FiscalProvider,
    ids: readonly string[],
    found: { reasons: Map<string, string>; registerRefused: Set<string> },
    issue: (id: string) => Promise<unknown>,
  ): Promise<string | null> {
    if (ids.length === 0) return null;
    try {
      // Once for all of them: a wrong PIN, say, is not tried again for every receipt.
      await this.receipts.prepareRegister(provider);
    } catch (error) {
      this.logger.warn({ err: error, missing: ids.length }, 'No receipts can be issued now');
      return reasonFor(error);
    }
    for (const id of ids) {
      try {
        await issue(id);
      } catch (error) {
        const reason = reasonFor(error);
        found.reasons.set(id, reason);
        if (error instanceof FiscalProviderError && error.aboutRegister) {
          found.registerRefused.add(id);
        }
        this.logger.warn({ id, err: error }, 'Missing receipt not issued yet');
        // Checkbox went away: asking for the rest would only wait for timeouts. Any other trouble
        // may be this receipt's own, and must not hold up the others.
        if (reason === NO_ANSWER) return reason;
      }
    }
    return null;
  }

  /** Receipts started and not finished, the oldest first; not COD drafts, which wait for parcels. */
  private pendingRows(since: Date, until: Date): Promise<ReceiptRow[]> {
    return this.db
      .select()
      .from(fiscalReceipts)
      .where(
        and(
          eq(fiscalReceipts.status, 'pending'),
          isNull(fiscalReceipts.waybillNumber),
          gt(fiscalReceipts.createdAt, since),
          lt(fiscalReceipts.createdAt, until),
        ),
      )
      .orderBy(asc(fiscalReceipts.createdAt), asc(fiscalReceipts.id));
  }

  /** Card payments whose receipt job never got as far as our row. */
  private async salesWithoutRow(from: Date, to: Date): Promise<string[]> {
    const paid = await this.payments.cardPaymentsSucceeded(from, to);
    const rows = await this.db
      .select({ paymentId: fiscalReceipts.paymentId })
      .from(fiscalReceipts)
      .where(inArray(fiscalReceipts.paymentId, paid));
    const known = new Set(rows.map((row) => row.paymentId));
    return paid.filter((id) => !known.has(id));
  }

  /**
   * Refunds without a return receipt whose sale receipt is settled. The others wait for it, or
   * never get one (cash on delivery with receipts switched off).
   */
  private async returnsWithoutRow(from: Date, to: Date): Promise<string[]> {
    const refunded = await this.refunds.succeededBetween(from, to);
    const [returned, sold] = await Promise.all([
      this.db
        .select({ refundId: fiscalReceipts.refundId })
        .from(fiscalReceipts)
        .where(
          inArray(
            fiscalReceipts.refundId,
            refunded.map(({ id }) => id),
          ),
        ),
      this.db
        .select({ paymentId: fiscalReceipts.paymentId })
        .from(fiscalReceipts)
        .where(
          and(
            inArray(
              fiscalReceipts.paymentId,
              refunded.map(({ paymentId }) => paymentId),
            ),
            ne(fiscalReceipts.status, 'pending'),
          ),
        ),
    ]);
    const done = new Set(returned.map((row) => row.refundId));
    const settled = new Set(sold.map((row) => row.paymentId));
    return refunded
      .filter(({ id, paymentId }) => !done.has(id) && settled.has(paymentId))
      .map(({ id }) => id);
  }
}

/** The payment or refund a receipt is for: exactly one is set (CHECK kind_matches_source). */
function sourceOf(row: ReceiptRow): string {
  return row.paymentId ?? row.refundId ?? '';
}

/** Checkbox's code, or the error's class: never its message, which may hold details. */
function reasonFor(error: unknown): string {
  if (error instanceof FiscalProviderError) return error.code ?? 'not_issued';
  return error instanceof Error ? error.name : 'unknown';
}
