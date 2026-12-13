import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { CardPaymentProvider, PaymentAttempt, PaymentStatus } from '@shop/contracts';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OrdersService } from '../orders/orders.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken } from '../platform/secret-token.js';
import { OFFERED_PROVIDERS, PAYMENT_PROVIDERS } from './payment-provider.js';
import type {
  CreatedPayment,
  OfferedProviders,
  PaymentProviders,
  ProviderUpdate,
} from './payment-provider.js';
import {
  paymentExcess,
  paymentExpired,
  paymentFailed,
  paymentSucceeded,
} from './payments.events.js';
import { paymentEvents, payments, RETIRE_REASONS } from './payments.schema.js';

/**
 * ADR 0019: a payment page closes this long before the order's `payment_due_at`, so a payment
 * made at the last moment reaches its final status before the expiry job runs.
 */
export const PAGE_CLOSE_MARGIN_MS = 5 * 60 * 1000;

/**
 * ADR 0019: the shortest life a new payment page may have, enough for 3-D Secure (#226, P1).
 * A new attempt therefore needs `PAGE_CLOSE_MARGIN_MS + MIN_PAGE_LIFE_MS` of the window left.
 */
export const MIN_PAGE_LIFE_MS = 10 * 60 * 1000;

/**
 * How long an attempt may wait for its provider's answer before a repeat of its key stops
 * saying "in progress" (#226, P2): the provider call times out after 10 s, plus margin for the
 * commit. Older than this, the request that started it crashed or was cut off by a deploy.
 */
export const PROVIDER_CALL_GRACE_MS = 30 * 1000;

/**
 * Card attempts one order may have (#181 G11, Q6): each costs provider calls on the shop's
 * credentials, so a script with fresh keys cannot drive them without limit. Counted in
 * `payments`, under the per-order lock.
 */
export const MAX_ATTEMPTS_PER_ORDER = 10;

/** Why open attempts were retired; stored as their `failure_reason`. */
export type RetireReason = (typeof RETIRE_REASONS)[number];

const isRetireReason = (reason: string | null): boolean =>
  (RETIRE_REASONS as readonly (string | null)[]).includes(reason);

/** An invoice to remove at its provider once the retiring transaction has committed. */
export interface RetiredInvoice {
  readonly provider: CardPaymentProvider;
  readonly ref: string;
}

/** Reconciliation asks about attempts open this long; webhooks usually arrive well before. */
export const RECONCILE_AFTER_MS = 2 * 60 * 1000;

/** Attempts read per query; a pass pages through all of them (#181, G5). */
export const RECONCILE_BATCH = 100;

/**
 * How long after its page closed a retired attempt is still asked about (#181 Q1): a payment
 * made just before `expires_at` may reach the provider's final status a little later.
 */
export const RETIRED_RECONCILE_MS = 10 * 60 * 1000;

/**
 * Lifecycle order of statuses, for two updates with the same provider time (#181, G3). A
 * success outranks a decline or an expiry, so money taken in the same second as a recorded
 * decline is still recorded (#226, P3); the reverse is ignored by `applyUpdate` anyway.
 */
const STATUS_RANK: Readonly<Record<PaymentStatus, number>> = {
  created: 0,
  processing: 1,
  failed: 2,
  expired: 2,
  succeeded: 3,
};

/** What one reconciliation pass did, for its log line. */
export interface ReconcileSummary {
  /** Attempts whose status the provider reported (applied, repeated or ignored). */
  readonly checked: number;
  /** Attempts the provider could not tell us about this time. */
  readonly failedChecks: number;
  /** Attempts without a provider reference, marked failed once their invoice closed. */
  readonly unconfirmed: number;
  /**
   * Attempts whose provider has no client in this process (no credentials): never checked until
   * someone fixes the configuration (#185, J3). Logged as an error each pass.
   */
  readonly unreachable: number;
}

/** Injection token: the public URLs providers send customers and webhooks to. */
export const PAYMENT_URLS = Symbol('PAYMENT_URLS');

export interface PaymentUrls {
  /** This API's public address, for webhooks. */
  readonly publicApiUrl: string;
  /** The storefront's public address, for the customer's return. */
  readonly storefrontUrl: string;
}

/** Who asks to pay: the order's customer by session, or a guest by the order's token. */
export interface PaymentCaller {
  readonly userId?: string;
  readonly orderToken?: string;
}

type PaymentRow = typeof payments.$inferSelect;

/** What an outbox event about a failed attempt needs. */
const FAILED_ROW = { id: payments.id, orderId: payments.orderId, provider: payments.provider };
type FailedRow = Pick<PaymentRow, keyof typeof FAILED_ROW>;

/** What reconciliation reads about an attempt. */
const ATTEMPT_TO_CHECK = {
  id: payments.id,
  provider: payments.provider,
  providerRef: payments.providerRef,
  expiresAt: payments.expiresAt,
};

type AttemptToCheck = Pick<PaymentRow, keyof typeof ATTEMPT_TO_CHECK>;

const CURRENCY = 'UAH';

const conflict = (code: string, detail: string) =>
  new ProblemException(HttpStatus.CONFLICT, { code, detail });

/** Seconds to suggest before a new attempt after a provider failure (#185, J7). */
const PROVIDER_RETRY_AFTER_S = 30;

const providerUnavailable = () =>
  new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'provider_unavailable',
    detail:
      'The payment provider did not answer; nothing was charged. Try again with a new Idempotency-Key, or choose another provider.',
    headers: { 'Retry-After': String(PROVIDER_RETRY_AFTER_S) },
  });

const paymentInProgress = () =>
  conflict(
    'payment_in_progress',
    'A payment for this order is being processed. Wait a moment and check the order.',
  );

/** The attempt was retired: a newer one replaced it, or the order was cancelled or switched. */
const attemptRetired = () =>
  conflict(
    'attempt_retired',
    'This payment attempt was replaced by a newer one, or the order was cancelled or switched to cash on delivery. Check the order.',
  );

/**
 * Payments (ADR 0019, #169). A card payment attempt is written and committed before the
 * provider is called, so nothing the customer could pay is ever without a row; if we crash
 * after the call, the invoice nobody saw simply expires. The provider is called directly,
 * because the customer is waiting for the page (CLAUDE.md, "Direct calls vs. the queue"), and a
 * failure is never retried for them.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProviders,
    @Inject(OFFERED_PROVIDERS) private readonly offered: OfferedProviders,
    @Inject(PAYMENT_URLS) private readonly urls: PaymentUrls | undefined,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * A provider's webhook (ADR 0019, #171): verified over the raw bytes, then applied. A bad
   * signature stores nothing and answers 401; everything else answers 200, a repeat included,
   * so the provider stops retrying. No call to any other service happens here.
   */
  async handleWebhook(
    provider: CardPaymentProvider,
    rawBody: Buffer | undefined,
    signature: string | undefined,
    toUpdate: () => ProviderUpdate,
  ): Promise<void> {
    const client = this.providers.get(provider);
    const verified =
      client !== undefined &&
      rawBody !== undefined &&
      (await client.verifyWebhook(rawBody, signature));
    if (!verified) {
      this.logger.warn({ provider }, 'Webhook with a bad or missing signature refused');
      throw new ProblemException(HttpStatus.UNAUTHORIZED, {
        code: 'invalid_signature',
        detail: 'The signature does not check out.',
        // RFC 9110: a 401 names how to authenticate (#185 J15).
        headers: { 'www-authenticate': `Signature realm="${provider}"` },
      });
    }
    const update = toUpdate();
    if (update.payload.unreadable === true) {
      // Signed by the provider, yet not what its docs describe: stored as ignored (ADR 0019).
      this.logger.error({ provider }, 'Verified webhook we cannot read; stored as ignored');
    }
    await this.applyUpdate(update);
  }

  /**
   * Applies one provider update in one transaction (ADR 0019, "Webhooks" steps 3-7): records it,
   * drops a repeat or a stale update, changes the payment, and for a success marks the order
   * paid, or flags money it cannot use. Webhooks and the reconciliation job (3l) both use it.
   */
  async applyUpdate(
    update: ProviderUpdate,
  ): Promise<'applied' | 'stale' | 'ignored' | 'duplicate'> {
    let applied: { paymentId: string; orderId: string; excessReason: string | null } | undefined;
    let paidExcess: string | null = null;
    const outcome = await this.db.transaction(async (tx) => {
      const [event] = await tx
        .insert(paymentEvents)
        .values({
          provider: update.provider,
          dedupKey: update.dedupKey,
          payload: update.payload,
          outcome: 'ignored',
        })
        .onConflictDoNothing()
        .returning({ id: paymentEvents.id });
      // The same update again (a retry, or two deliveries at once): already handled.
      if (event === undefined) return 'duplicate';

      const [payment] = await tx
        .select()
        .from(payments)
        .where(
          and(eq(payments.provider, update.provider), eq(payments.providerRef, update.providerRef)),
        )
        .for('update');
      const finish = async (outcome: 'applied' | 'stale' | 'ignored') => {
        await tx
          .update(paymentEvents)
          .set({ outcome, paymentId: payment?.id ?? null })
          .where(eq(paymentEvents.id, event.id));
        return outcome;
      };
      if (payment === undefined) {
        this.logger.warn({ provider: update.provider }, 'Update for a payment we do not know');
        return finish('ignored');
      }
      if (update.status === 'reversed') {
        // Money returned outside our refunds (e.g. by hand in the merchant cabinet): staff must
        // look. Refund states come with Phase 4 (#171, decision 3).
        this.logger.error(
          { paymentId: payment.id, provider: update.provider },
          'Payment reversed outside the shop',
        );
        return finish('ignored');
      }
      if (update.status === 'ignored') return finish('ignored');
      // The newer update wins: monobank may deliver them out of order (its docs). Two with the
      // same time (monobank's are to the second) apply in lifecycle order, so `processing` and
      // `success` in one second still end as succeeded (#181, G3).
      if (isStale(update, payment)) {
        return finish('stale');
      }
      if (payment.status === 'succeeded' && update.status !== 'succeeded') {
        // Taken money never "un-succeeds" here; returns come as refunds (Phase 4).
        this.logger.error(
          { paymentId: payment.id, to: update.status },
          'Succeeded payment reported otherwise',
        );
        return finish('ignored');
      }
      if (
        (payment.status === 'failed' || payment.status === 'expired') &&
        update.status !== 'succeeded'
      ) {
        // A finished attempt only comes back if money was taken after all (#185, J4): a retired
        // attempt's invoice reporting `processing` must not block the order again.
        return finish('ignored');
      }

      await tx
        .update(payments)
        .set({
          status: update.status,
          providerModifiedAt: update.modifiedAt,
          // A retired attempt paid after all is no longer failed for any reason (#181, G10).
          ...(update.status === 'succeeded' && { failureReason: null }),
          // The provider's time of the first success: when the money reached us (#185 J5). A later
          // success report (LiqPay `wait_compensation` then `success`) keeps it.
          ...(update.status === 'succeeded' &&
            payment.status !== 'succeeded' && { settledAt: update.modifiedAt }),
          // Only an open attempt gets here as failed (J4), so no retirement reason is lost.
          ...(update.status === 'failed' && { failureReason: update.failureReason }),
        })
        .where(eq(payments.id, payment.id));

      if (update.status === 'succeeded' && payment.status !== 'succeeded') {
        // The order's other open pages, locked before the order row (as cancel and switch-to-COD
        // lock them), so they can be closed if this payment pays the order (#198 L2).
        const leftovers = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.orderId, payment.orderId),
              eq(payments.method, 'card'),
              eq(payments.status, 'created'),
              ne(payments.id, payment.id),
            ),
          )
          .orderBy(asc(payments.id))
          .for('update');
        const excessReason = await this.settle(payment, update, tx);
        paidExcess = excessReason;
        if (excessReason === null && leftovers.length > 0) {
          // Paid: nothing else may take money for this order. Their invoices are removed after
          // commit by `payments.remove_leftover_invoices`, which consumes `payment.succeeded`:
          // no outside call from here (CLAUDE.md). One in `processing` is left alone: the
          // customer may be on its 3-D Secure page, and a second success becomes `excess`.
          const closed = await tx
            .update(payments)
            .set({ status: 'failed', failureReason: 'order_paid' })
            .where(
              and(
                inArray(
                  payments.id,
                  leftovers.map((row) => row.id),
                ),
                eq(payments.status, 'created'),
              ),
            )
            .returning(FAILED_ROW);
          await this.tellFailed(closed, 'order_paid', tx);
        }
        await this.outbox.write(
          excessReason === null ? paymentSucceeded : paymentExcess,
          {
            aggregateType: 'payment',
            aggregateId: payment.id,
            payload: {
              paymentId: payment.id,
              orderId: payment.orderId,
              provider: payment.provider,
              excessReason,
              failureReason: null,
            },
          },
          tx,
        );
      } else if (update.status === 'failed') {
        // A payment already failed never gets here (J4 ignores it above), so this is told once.
        await this.tellFailed([payment], update.failureReason, tx);
      } else if (update.status === 'expired') {
        await this.tellFailed([payment], null, tx, paymentExpired);
      }
      applied = { paymentId: payment.id, orderId: payment.orderId, excessReason: paidExcess };
      return finish('applied');
    });
    if (applied !== undefined) {
      // After commit, IDs only (#198 L20).
      this.logger.log(
        { ...applied, provider: update.provider, status: update.status },
        'Payment update applied',
      );
    }
    return outcome;
  }

  /**
   * A succeeded payment pays its order, in the same transaction (docs/architecture.md, "Payment
   * confirmation"); or, when the order cannot take it, the payment is flagged so its money goes
   * back (ADR 0019). Returns the excess reason, or null when the order is now paid.
   */
  private async settle(payment: PaymentRow, update: ProviderUpdate, tx: Transaction) {
    let reason: 'duplicate' | 'order_not_payable' | null = 'order_not_payable';
    if (update.amount === payment.amount && update.currency === payment.currency) {
      const result = await this.orders.applyEvent(
        payment.orderId,
        {
          type: 'payment_succeeded',
          actor: 'system',
          amount: update.amount,
          currency: update.currency,
        },
        null,
        tx,
      );
      if (result.ok) {
        reason = null;
      } else {
        // Paid already by another payment (both providers), or cancelled meanwhile.
        const [other] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.orderId, payment.orderId),
              ne(payments.id, payment.id),
              eq(payments.status, 'succeeded'),
              isNull(payments.excessReason),
            ),
          )
          .limit(1);
        reason = other === undefined ? 'order_not_payable' : 'duplicate';
      }
    }
    if (reason !== null) {
      this.logger.error(
        { paymentId: payment.id, reason },
        'Payment taken that the order cannot use; it must be refunded',
      );
      await tx.update(payments).set({ excessReason: reason }).where(eq(payments.id, payment.id));
    }
    return reason;
  }

  /** A COD order's payment record, in checkout's transaction: Nova Poshta collects (#169). */
  async createCodPayment(orderId: string, amount: number, tx: Transaction): Promise<void> {
    await tx.insert(payments).values({
      orderId,
      method: 'cod',
      provider: 'nova_poshta',
      amount,
      currency: CURRENCY,
    });
  }

  /**
   * Starts a card payment for an order (ADR 0019, "Payment attempt"). A repeat with the same
   * `idempotencyKey` returns the same attempt; a new attempt retires an earlier unpaid one.
   */
  async startCardPayment(
    orderId: string,
    caller: PaymentCaller,
    provider: CardPaymentProvider,
    idempotencyKey: string,
  ): Promise<PaymentAttempt> {
    const order = await this.orders.orderForPayment(orderId, caller);
    if (order === undefined) {
      throw new ProblemException(HttpStatus.NOT_FOUND, {
        code: 'not_found',
        detail: 'No such order.',
      });
    }
    // Scoped to the order: the same key on another order is another attempt.
    const key = hashSecretToken(`order:${order.id}:${idempotencyKey}`);
    const earlier = await this.byKey(key);
    if (earlier !== undefined) return this.replay(earlier, provider);

    if (order.status !== 'pending_payment') {
      throw conflict('order_not_payable', 'This order is not waiting for a card payment.');
    }
    const client = this.offered.has(provider) ? this.providers.get(provider) : undefined;
    if (client === undefined || this.urls === undefined) {
      throw conflict('provider_not_enabled', 'This payment provider is not offered.');
    }
    const dueAt = order.paymentDueAt;
    // The page closes `PAGE_CLOSE_MARGIN_MS` before the deadline and must stay open at least
    // `MIN_PAGE_LIFE_MS`: a shorter one would close during 3-D Secure (#226, P1).
    if (dueAt === null || dueAt.getTime() - Date.now() < PAGE_CLOSE_MARGIN_MS + MIN_PAGE_LIFE_MS) {
      throw conflict(
        'payment_window_closing',
        'The time to pay this order is about to run out. Place the order again.',
      );
    }
    const expiresAt = new Date(dueAt.getTime() - PAGE_CLOSE_MARGIN_MS);

    let created: { payment: PaymentRow; retired: RetiredInvoice[] };
    try {
      created = await this.db.transaction((tx) =>
        this.insertAttempt(order.id, order.totalAmount, provider, key, expiresAt, tx),
      );
    } catch (error) {
      // The same attempt sent twice at once: the other request inserted it first.
      if (isUniqueViolation(error, 'payments_idempotency_key_unique')) {
        const row = await this.byKey(key);
        if (row !== undefined) return this.replay(row, provider);
      }
      throw error;
    }

    await this.cancelInvoices(created.retired);

    const { payment } = created;
    let result: CreatedPayment;
    try {
      result = await client.createPayment({
        paymentId: payment.id,
        orderNumber: order.number,
        amount: payment.amount,
        expiresAt,
        returnUrl: `${this.urls.storefrontUrl}/orders/${order.id}`,
        webhookUrl: `${this.urls.publicApiUrl}/webhooks/${provider}`,
        locale: order.locale,
      });
    } catch (error) {
      this.logger.warn({ err: error, provider, paymentId: payment.id }, 'Payment provider failed');
      // Compare-and-set: an attempt retired meanwhile keeps its retirement reason (G10).
      await this.db.transaction(async (tx) => {
        const failed = await tx
          .update(payments)
          .set({ status: 'failed', failureReason: 'provider_unavailable' })
          .where(and(eq(payments.id, payment.id), eq(payments.status, 'created')))
          .returning(FAILED_ROW);
        await this.tellFailed(failed, 'provider_unavailable', tx);
      });
      throw providerUnavailable();
    }

    // The reference is stored whatever happened meanwhile, so the invoice stays findable.
    const [stored] = await this.db
      .update(payments)
      .set({ providerRef: result.providerRef, paymentAction: result.action })
      .where(eq(payments.id, payment.id))
      .returning();
    if (stored === undefined) throw new Error('Payment row vanished');
    if (stored.status !== 'created') {
      // Retired while the provider answered (a newer attempt, a cancel, a switch to COD): this
      // page must not be handed out, and its invoice goes (#181, G7). The retiring request saw
      // no reference, so it could not remove the invoice itself.
      if (result.providerRef !== null) {
        await this.cancelInvoices([{ provider, ref: result.providerRef }]);
      }
      throw attemptRetired();
    }
    return toAttempt(stored);
  }

  /**
   * Makes everyone who starts, retires or judges an order's payment attempts take turns, until
   * `tx` ends: a new attempt, the expiry job, and (3l-2) cancel and switch to COD. An advisory
   * lock, because the order row belongs to the orders module.
   */
  async lockOrderPayments(orderId: string, tx: Transaction): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pay:${orderId}`}, 0))`);
  }

  /**
   * Retires an order's open attempts, the caller holding `lockOrderPayments`: a new attempt
   * replaces them, or the customer cancels or switches to COD (#174). Unpaid ones become
   * `failed` with `reason`; an attempt in `processing` refuses with 409 `payment_in_progress`,
   * because the customer may be on its 3-D Secure page right now (ADR 0019). Returns the
   * invoices to remove with `cancelInvoices` once the transaction has committed.
   *
   * Card attempts only: a COD order's payment row is Nova Poshta's to settle (#182, H6). The rows
   * are locked, so a webhook still committing is waited for and its status seen: a payment that
   * just succeeded is never overwritten (#181, G1), and one that just became `processing` refuses.
   */
  async retireOpenAttempts(
    orderId: string,
    reason: RetireReason,
    tx: Transaction,
  ): Promise<RetiredInvoice[]> {
    const open = await tx
      .select({
        id: payments.id,
        status: payments.status,
        provider: payments.provider,
        ref: payments.providerRef,
      })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.method, 'card'),
          inArray(payments.status, ['created', 'processing']),
        ),
      )
      .for('update');
    if (open.some((row) => row.status === 'processing')) throw paymentInProgress();
    if (open.length > 0) {
      const retired = await tx
        .update(payments)
        .set({ status: 'failed', failureReason: reason })
        .where(
          and(
            inArray(
              payments.id,
              open.map((row) => row.id),
            ),
            eq(payments.status, 'created'),
          ),
        )
        .returning(FAILED_ROW);
      await this.tellFailed(retired, reason, tx);
    }
    return open.flatMap((row) =>
      row.ref === null || row.provider === 'nova_poshta'
        ? []
        : [{ provider: row.provider, ref: row.ref }],
    );
  }

  /**
   * Removes retired invoices at their provider, after commit (ADR 0019). Best effort: one that
   * cannot be removed still expires on its own, and a payment there becomes `excess`.
   */
  async cancelInvoices(retired: readonly RetiredInvoice[]): Promise<void> {
    for (const { provider, ref } of retired) {
      await this.providers
        .get(provider)
        ?.cancelUnpaid(ref)
        .catch((error: unknown) => {
          this.logger.warn({ err: error, provider }, 'Could not remove a retired invoice');
        });
    }
  }

  /**
   * Removes the invoices of an order's attempts closed because another one paid it (#198 L2).
   * Run by the job consuming `payment.succeeded`, after the webhook committed. Idempotent: an
   * invoice already removed, or one that cannot be (LiqPay), is only logged.
   */
  async removeLeftoverInvoices(orderId: string): Promise<void> {
    const rows = await this.db
      .select({ provider: payments.provider, ref: payments.providerRef })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.status, 'failed'),
          eq(payments.failureReason, 'order_paid'),
          isNotNull(payments.providerRef),
        ),
      );
    await this.cancelInvoices(
      rows.flatMap((row) =>
        row.ref === null || row.provider === 'nova_poshta'
          ? []
          : [{ provider: row.provider, ref: row.ref }],
      ),
    );
  }

  /** Whether the customer is in the middle of paying (e.g. on the bank's 3-D Secure page). */
  async hasAttemptInProgress(orderId: string, tx: Transaction): Promise<boolean> {
    const [row] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.status, 'processing')))
      .limit(1);
    return row !== undefined;
  }

  /**
   * One reconciliation pass (ADR 0019, "Reconciliation"): asks the provider about every card
   * attempt still open `RECONCILE_AFTER_MS` after it started, and every retired attempt whose page
   * could still take money, and applies each answer through the webhook's path, so a later
   * webhook is a harmless duplicate. Pages through all of them, so attempts that are always
   * skipped cannot hide newer ones (#181, G5). A provider failure only skips that attempt until
   * the next pass; nothing is ever paid again.
   */
  async reconcileOpenAttempts(now: Date): Promise<ReconcileSummary> {
    const summary = { checked: 0, failedChecks: 0, unconfirmed: 0, unreachable: 0 };
    const startedBefore = new Date(now.getTime() - RECONCILE_AFTER_MS);
    // By ID: UUIDv7 follows creation order, and unlike `created_at` (microseconds) it pages
    // exactly from a value read back into JavaScript.
    let afterId: string | undefined;
    for (;;) {
      const page = await this.db
        .select(ATTEMPT_TO_CHECK)
        .from(payments)
        .where(
          and(
            eq(payments.method, 'card'),
            inArray(payments.status, ['created', 'processing']),
            lt(payments.createdAt, startedBefore),
            afterId === undefined ? undefined : gt(payments.id, afterId),
          ),
        )
        .orderBy(asc(payments.id))
        .limit(RECONCILE_BATCH);
      for (const attempt of page) await this.reconcileOne(attempt, now, summary);
      afterId = page.at(-1)?.id;
      if (afterId === undefined || page.length < RECONCILE_BATCH) break;
    }

    // Failed attempts whose provider page may still have been paid until it closed: retired ones
    // (removing an invoice is best effort, and LiqPay cannot remove one, #181 G2), and declined
    // ones, where the customer may have tried another card on the same page (#198 L4).
    let after: { readonly expiresAt: Date; readonly id: string } | undefined;
    for (;;) {
      const page = await this.db
        .select(ATTEMPT_TO_CHECK)
        .from(payments)
        .where(
          and(
            eq(payments.method, 'card'),
            eq(payments.status, 'failed'),
            isNotNull(payments.providerRef),
            gt(payments.expiresAt, new Date(now.getTime() - RETIRED_RECONCILE_MS)),
            after === undefined
              ? undefined
              : sql`(${payments.expiresAt}, ${payments.id}) > (${after.expiresAt}, ${after.id})`,
          ),
        )
        .orderBy(asc(payments.expiresAt), asc(payments.id))
        .limit(RECONCILE_BATCH);
      for (const attempt of page) await this.reconcileOne(attempt, now, summary);
      const last = page.at(-1);
      // A retired card attempt always has `expires_at` (the query's `gt` keeps no null).
      if (last?.expiresAt == null || page.length < RECONCILE_BATCH) break;
      after = { expiresAt: last.expiresAt, id: last.id };
    }
    return summary;
  }

  /** Asks the provider about one attempt and applies the answer; counts what happened. */
  private async reconcileOne(
    attempt: AttemptToCheck,
    now: Date,
    summary: { checked: number; failedChecks: number; unconfirmed: number; unreachable: number },
  ): Promise<void> {
    if (attempt.providerRef === null) {
      // The provider's answer never reached us (a crash between the call and the update).
      // The customer never got its link, and once `expires_at` passes the invoice is closed
      // too, so nothing can still be paid there (#173, decision 3).
      if (attempt.expiresAt !== null && attempt.expiresAt <= now) {
        summary.unconfirmed += await this.failUnconfirmed(attempt.id);
      }
      return;
    }
    const client =
      attempt.provider === 'nova_poshta' ? undefined : this.providers.get(attempt.provider);
    if (client === undefined) {
      // A lost payment could hide here: the API and the worker must share payment settings
      // (#185, J3). An error, so it is seen and alerted on, not a warning.
      summary.unreachable += 1;
      this.logger.error(
        { paymentId: attempt.id, provider: attempt.provider },
        'Payment attempt cannot be checked: no credentials for its provider in this process',
      );
      return;
    }
    try {
      const update = await client.fetchStatus({
        providerRef: attempt.providerRef,
        expiresAt: attempt.expiresAt,
      });
      if (update !== null) await this.applyUpdate(update);
      summary.checked += 1;
    } catch (error) {
      summary.failedChecks += 1;
      this.logger.warn({ err: error, paymentId: attempt.id }, 'Payment status check failed');
    }
  }

  /** Compare-and-set: an attempt that got its `provider_ref` meanwhile is left alone. */
  private async failUnconfirmed(paymentId: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      const failed = await tx
        .update(payments)
        .set({ status: 'failed', failureReason: 'no_invoice' })
        .where(
          and(
            eq(payments.id, paymentId),
            inArray(payments.status, ['created', 'processing']),
            isNull(payments.providerRef),
          ),
        )
        .returning(FAILED_ROW);
      await this.tellFailed(failed, 'no_invoice', tx);
      return failed.length;
    });
  }

  /**
   * Tells the outbox that these attempts failed (or expired), in the transaction that changed
   * them: every way into `failed` has its event, with its reason (#185 J12).
   */
  private async tellFailed(
    rows: readonly FailedRow[],
    failureReason: string | null,
    tx: Transaction,
    event: typeof paymentFailed = paymentFailed,
  ): Promise<void> {
    for (const row of rows) {
      await this.outbox.write(
        event,
        {
          aggregateType: 'payment',
          aggregateId: row.id,
          payload: {
            paymentId: row.id,
            orderId: row.orderId,
            provider: row.provider,
            excessReason: null,
            failureReason,
          },
        },
        tx,
      );
    }
  }

  /**
   * In one transaction, under a lock on the order's attempts: refuses while one is being
   * processed, retires unpaid ones, checks the order is still payable, and inserts the new
   * attempt.
   */
  private async insertAttempt(
    orderId: string,
    amount: number,
    provider: CardPaymentProvider,
    key: string,
    expiresAt: Date,
    tx: Transaction,
  ) {
    await this.lockOrderPayments(orderId, tx);
    const retired = await this.retireOpenAttempts(orderId, 'replaced', tx);
    // Again under the lock, and after retiring waited for any webhook on the old attempts: a
    // cancel, a switch to COD, the expiry job or a payment may have committed since the first
    // check (#181, G6). Throwing rolls the retirement back too.
    if ((await this.orders.currentStatus(orderId, tx)) !== 'pending_payment') {
      throw conflict('order_not_payable', 'This order is not waiting for a card payment.');
    }
    // After the checks above, so an attempt in progress answers `payment_in_progress`. Only
    // attempts that gave the customer a page count: a provider outage spends none (#198 L10).
    const [attempts] = await tx
      .select({ count: count() })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.method, 'card'),
          isNotNull(payments.paymentAction),
        ),
      );
    if ((attempts?.count ?? 0) >= MAX_ATTEMPTS_PER_ORDER) {
      throw conflict(
        'too_many_attempts',
        `This order has had ${String(MAX_ATTEMPTS_PER_ORDER)} payment attempts. Choose cash on delivery, or place the order again.`,
      );
    }
    const [payment] = await tx
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider,
        amount,
        currency: CURRENCY,
        idempotencyKey: key,
        expiresAt,
      })
      .returning();
    if (payment === undefined) throw new Error('Payment insert returned no row');
    return { payment, retired };
  }

  private async byKey(key: string): Promise<PaymentRow | undefined> {
    const [row] = await this.db.select().from(payments).where(eq(payments.idempotencyKey, key));
    return row;
  }

  /**
   * The earlier attempt for a repeated key (#181, G9): a retired one is refused, so its page is
   * not handed out again; one whose provider call is still running is in progress; one that
   * failed at the provider fails the same way, and a new try needs a new key (#185, J7). One
   * still without a page after `PROVIDER_CALL_GRACE_MS` lost its request (a crash, a deploy):
   * it will never get a page, so it answers as a provider failure, never "in progress" (#226, P2).
   */
  private replay(row: PaymentRow, provider: CardPaymentProvider): PaymentAttempt {
    // The same key for another provider is another request, refused as for checkout (#198 L10).
    if (row.provider !== provider) {
      throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'idempotency_key_reused',
        detail: 'This Idempotency-Key was already used with another provider. Send a new key.',
      });
    }
    if (row.status === 'failed' && isRetireReason(row.failureReason)) throw attemptRetired();
    if (row.paymentAction === null) {
      const callMayBeRunning =
        row.status === 'created' && Date.now() - row.createdAt.getTime() < PROVIDER_CALL_GRACE_MS;
      throw callMayBeRunning ? paymentInProgress() : providerUnavailable();
    }
    return toAttempt(row);
  }
}

function toAttempt(row: PaymentRow): PaymentAttempt {
  if (row.paymentAction === null || row.expiresAt === null || row.provider === 'nova_poshta') {
    throw new Error('Not a card attempt with a payment page');
  }
  return {
    paymentId: row.id,
    provider: row.provider,
    status: row.status,
    amount: { amount: row.amount, currency: row.currency },
    expiresAt: row.expiresAt.toISOString(),
    action: row.paymentAction,
  };
}

/** Older than what we have, or as old and not later in the lifecycle (#181, G3). */
function isStale(update: ProviderUpdate, payment: PaymentRow): boolean {
  const known = payment.providerModifiedAt;
  if (known === null || update.modifiedAt > known) return false;
  if (update.modifiedAt < known || update.status === 'ignored' || update.status === 'reversed') {
    return true;
  }
  return STATUS_RANK[update.status] <= STATUS_RANK[payment.status];
}
