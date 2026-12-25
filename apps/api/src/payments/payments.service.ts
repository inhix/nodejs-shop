import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AdminPayment,
  CardPaymentProvider,
  PaymentAttempt,
  PaymentMethod,
  PaymentStatus,
} from '@shop/contracts';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  sql,
} from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OrdersService } from '../orders/orders.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken } from '../platform/secret-token.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { OFFERED_PROVIDERS, PAYMENT_PROVIDERS, PaymentProviderError } from './payment-provider.js';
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
  paymentPartlyRefunded,
  paymentSucceeded,
} from './payments.events.js';
import { canChangePaymentStatus } from './payment-status-rules.js';
import { paymentEvents, payments, refunds, RETIRE_REASONS } from './payments.schema.js';
import { RefundsService } from './refunds.service.js';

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
 * How long one reconciliation pass may keep starting status checks (#228, B2). Each check can
 * take the provider's 10 s timeout, and a deploy stops the worker after at most 120 s (Fargate's
 * limit), so a pass stops early and the next one continues where it stopped.
 */
export const RECONCILE_BUDGET_MS = 60 * 1000;

/**
 * An attempt still open this long after its page closed has no final status from its provider
 * (#228, V2): logged as an error on every pass, for staff to look at. Nothing changes it.
 */
export const STUCK_AFTER_MS = 60 * 60 * 1000;

/** How long after the payment its refunds in the provider's cabinet are looked for (#472 T8). */
export const OUTSIDE_REFUND_DAYS = 30;

/**
 * What one look for them may cost. The payments queue runs one job at a time, so refunds and
 * reconciliation wait for it, and the providers do not document their rate limits.
 */
export const OUTSIDE_REFUND_LIMITS = { budgetMs: 30 * 1000, maxChecks: 100 } as const;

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
  /**
   * Open attempts whose page closed over `STUCK_AFTER_MS` ago (#228, V2): the provider never
   * gave them a final status. Logged as an error each pass.
   */
  readonly stuck: number;
  /** The pass ran out of `RECONCILE_BUDGET_MS`; the next one continues after it (#228, B2). */
  readonly stopped: boolean;
}

/** What one look for refunds made outside the shop did, for its log line. */
export type OutsideRefundSummary = Pick<
  ReconcileSummary,
  'checked' | 'failedChecks' | 'stopped'
> & {
  /** Refunds the shop did not know about. */
  readonly found: number;
};

/** Where the last reconciliation pass stopped, per query, so the next one continues there. */
interface ReconcileCursor {
  /** `findOutsideRefunds`: goes from the newest payment to the oldest. */
  paid?: string;
  open?: string;
  closed?: { readonly expiresAt: Date; readonly id: string };
}

type MutableSummary = { -readonly [K in keyof ReconcileSummary]: ReconcileSummary[K] };

/** Injection token: the public URLs providers send customers and webhooks to. */
export interface PaymentForReceipt {
  readonly id: string;
  readonly orderId: string;
  readonly method: PaymentMethod;
  readonly status: PaymentStatus;
  /** Kopiykas. */
  readonly amount: number;
  readonly excessReason: string | null;
}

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

/** The customer is paying right now (e.g. on the bank's 3-D Secure page), so the order waits. */
export function isAttemptInProgress(payment: Pick<PaymentRow, 'method' | 'status'>): boolean {
  return payment.method === 'card' && payment.status === 'processing';
}

type AttemptToCheck = Pick<PaymentRow, keyof typeof ATTEMPT_TO_CHECK>;

const CURRENCY = 'UAH';

type ExcessReason = NonNullable<typeof payments.$inferSelect.excessReason>;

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
  /**
   * Where reconciliation stopped (#228, B2, Q4). In this worker's memory: a restart, or another
   * worker, starts from the beginning, which only checks some attempts sooner.
   */
  private readonly cursor: ReconcileCursor = {};

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProviders,
    @Inject(OFFERED_PROVIDERS) private readonly offered: OfferedProviders,
    @Inject(PAYMENT_URLS) private readonly urls: PaymentUrls | undefined,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  /**
   * The card providers a customer can pay with now (#310), in `CARD_PAYMENT_PROVIDERS` order:
   * offered, with credentials, and with the URLs a payment needs. The same test as
   * `startCardPayment`'s, so checkout never places a card order that no attempt could pay.
   */
  offeredProviders(): CardPaymentProvider[] {
    if (this.urls === undefined) return [];
    return [...this.offered].filter((provider) => this.providers.has(provider));
  }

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
      if (update.status === 'succeeded') await this.lockOrderOf(update, tx);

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
        // Money returned: it confirms our refund, or records one made in the provider's cabinet
        // (ADR 0022, #255).
        if (payment.status !== 'succeeded') {
          const taken = takenAmount(update);
          this.logger.error(
            { paymentId: payment.id, provider: update.provider, status: payment.status, taken },
            'Reversal of a payment we never saw succeed',
          );
          if (taken === null) return finish('ignored');
          // Taken and returned before we heard of it (#484 X6): the order was never paid by it.
          await this.recordSuccess(payment, update, 'order_not_payable', tx);
          payment.amount = taken;
        } else if (update.amount !== payment.amount || update.currency !== payment.currency) {
          this.logger.error(
            { paymentId: payment.id, provider: update.provider },
            'Reversal of another amount than was paid; not taken for a refund',
          );
          await this.tellPartlyRefunded(payment, tx);
          return finish('ignored');
        }
        await this.refunds.onReversed(payment, update.modifiedAt, tx, update.fromFutureIncome);
        return finish('applied');
      }
      if (update.partlyReversed === true) {
        this.logger.error(
          { paymentId: payment.id, provider: update.provider },
          'Payment refunded in part outside the shop; not taken for a refund',
        );
        await this.tellPartlyRefunded(payment, tx);
        // The payment itself did not change: `provider_modified_at` stays the day it was paid,
        // which the payout check goes by.
        if (payment.status === 'succeeded') return finish('ignored');
      }
      if (update.status === 'ignored') return finish('ignored');
      // The newer update wins: monobank may deliver them out of order (its docs). Two with the
      // same time (monobank's are to the second) apply in lifecycle order, so `processing` and
      // `success` in one second still end as succeeded (#181, G3).
      if (isStale(update, payment)) {
        return finish('stale');
      }
      // Only the changes in PAYMENT_STATUS_TRANSITIONS, which the database enforces too.
      if (!canChangePaymentStatus(payment.status, update.status)) {
        // Taken money never "un-succeeds" here; returns come as refunds (Phase 4).
        if (payment.status === 'succeeded') {
          this.logger.error(
            { paymentId: payment.id, to: update.status },
            'Succeeded payment reported otherwise',
          );
        }
        // A finished attempt only comes back if money was taken after all (#185, J4): a retired
        // attempt's invoice reporting `processing` must not block the order again.
        return finish('ignored');
      }
      if (
        (payment.status === 'failed' || payment.status === 'expired') &&
        update.status === payment.status
      ) {
        // The same end reported again: it keeps the reason it already has (J4).
        return finish('ignored');
      }

      const firstSuccess = update.status === 'succeeded' && payment.status !== 'succeeded';
      await tx
        .update(payments)
        .set({
          // A first success is written below, together with its excess reason, so the one
          // counted payment per order index never sees an uncounted one as counted.
          ...(!firstSuccess && { status: update.status }),
          providerModifiedAt: update.modifiedAt,
          // A retired attempt paid after all is no longer failed for any reason (#181, G10).
          ...(update.status === 'succeeded' && { failureReason: null }),
          // Only an open attempt gets here as failed (J4), so no retirement reason is lost.
          ...(update.status === 'failed' && { failureReason: update.failureReason }),
        })
        .where(eq(payments.id, payment.id));

      if (firstSuccess) {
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
        await this.recordSuccess(payment, update, excessReason, tx);
        if (excessReason === null && leftovers.length > 0) {
          // Paid: nothing else may take money for this order. Their invoices are removed after
          // commit by `payments.remove_retired_invoice`, which consumes their `payment.failed`:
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
   * confirmation"); or, when the order cannot take it, the payment is to be flagged so its money
   * goes back (ADR 0019). Returns the excess reason, or null when the order is now paid; the
   * caller writes it with the payment's status.
   */
  private async settle(payment: PaymentRow, update: ProviderUpdate, tx: Transaction) {
    let reason: ExcessReason | null = 'order_not_payable';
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
    }
    return reason;
  }

  /** The provider took the money, for the order or as excess: recorded once, and told. */
  private async recordSuccess(
    payment: PaymentRow,
    update: ProviderUpdate,
    excessReason: ExcessReason | null,
    tx: Transaction,
  ): Promise<void> {
    await tx
      .update(payments)
      .set({
        status: 'succeeded',
        excessReason,
        // What was really taken (#423 M15): it is what goes back, and what the provider's own
        // lists show. The same as the order's for a payment that pays it.
        amount: takenAmount(update) ?? payment.amount,
        failureReason: null,
        // The provider's time of the first success: when the money reached us (#185 J5). A
        // later success report (LiqPay `wait_compensation` then `success`) keeps it.
        settledAt: update.modifiedAt,
        providerModifiedAt: update.modifiedAt,
      })
      .where(eq(payments.id, payment.id));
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
  }

  private async tellPartlyRefunded(payment: PaymentRow, tx: Transaction): Promise<void> {
    await this.outbox.write(
      paymentPartlyRefunded,
      {
        aggregateType: 'payment',
        aggregateId: payment.id,
        payload: { paymentId: payment.id, orderId: payment.orderId, provider: payment.provider },
      },
      tx,
    );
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
   * The customer paid Nova Poshta at pickup (#253): the order's COD payment becomes `succeeded`.
   * `settled_at` waits for the payout check (4m). In the caller's transaction; idempotent.
   */
  async markCodCollected(orderId: string, tx: Transaction): Promise<boolean> {
    const [payment] = await tx
      .update(payments)
      .set({ status: 'succeeded' })
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.method, 'cod'),
          eq(payments.status, 'created'),
        ),
      )
      .returning({ id: payments.id, orderId: payments.orderId, provider: payments.provider });
    if (payment === undefined) return false;
    await this.outbox.write(
      paymentSucceeded,
      {
        aggregateType: 'payment',
        aggregateId: payment.id,
        payload: {
          paymentId: payment.id,
          orderId: payment.orderId,
          provider: payment.provider,
          excessReason: null,
          failureReason: null,
        },
      },
      tx,
    );
    return true;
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

    let payment: PaymentRow;
    try {
      payment = await this.db.transaction((tx) =>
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

    // Retired attempts' invoices are removed by `payments.remove_retired_invoice`, after commit
    // and off this request: the customer never waits for that call (#228, V1).
    let result: CreatedPayment;
    try {
      result = await client.createPayment({
        paymentId: payment.id,
        orderNumber: order.number,
        amount: payment.amount,
        expiresAt,
        // `from=bank`: the order page waits a minute for the provider's confirmation (#334).
        returnUrl: storefrontLink(
          this.urls.storefrontUrl,
          order.locale,
          `/orders/${order.id}?from=bank`,
        ),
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
      // page must not be handed out (#181, G7). Its invoice goes too: the removal job waits for
      // the reference stored just above (#228, Q2).
      throw attemptRetired();
    }
    return toAttempt(stored);
  }

  /**
   * A success takes its turn before the payment is locked, in the order everyone else locks (#484
   * X5). Otherwise a page started while the success of a closed one commits is seen by neither
   * side: the success does not close it, and it still finds the order unpaid.
   */
  private async lockOrderOf(update: ProviderUpdate, tx: Transaction): Promise<void> {
    const [payment] = await tx
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(
        and(eq(payments.provider, update.provider), eq(payments.providerRef, update.providerRef)),
      );
    if (payment !== undefined) await this.lockOrderPayments(payment.orderId, tx);
  }

  /**
   * Makes everyone who starts, retires or judges an order's payment attempts take turns, until
   * `tx` ends: a new attempt, a success, the expiry job, cancel and switch to COD. An advisory
   * lock, because the order row belongs to the orders module.
   */
  async lockOrderPayments(orderId: string, tx: Transaction): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pay:${orderId}`}, 0))`);
  }

  /**
   * Retires an order's open attempts, the caller holding `lockOrderPayments`: a new attempt
   * replaces them, or the customer cancels or switches to COD (#174). Unpaid ones become
   * `failed` with `reason`; an attempt in `processing` refuses with 409 `payment_in_progress`,
   * because the customer may be on its 3-D Secure page right now (ADR 0019). Each retired
   * attempt's `payment.failed` makes `payments.remove_retired_invoice` remove its invoice after
   * commit (#228, V1).
   *
   * Card attempts only: a COD order's payment row is Nova Poshta's to settle (#182, H6). The rows
   * are locked, so a webhook still committing is waited for and its status seen: a payment that
   * just succeeded is never overwritten (#181, G1), and one that just became `processing` refuses.
   */
  async retireOpenAttempts(orderId: string, reason: RetireReason, tx: Transaction): Promise<void> {
    const open = await tx
      .select({ id: payments.id, method: payments.method, status: payments.status })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.method, 'card'),
          inArray(payments.status, ['created', 'processing']),
        ),
      )
      // In ID order, as the webhook path locks an order's attempts, so the two never deadlock.
      .orderBy(asc(payments.id))
      .for('update');
    if (open.some(isAttemptInProgress)) throw paymentInProgress();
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
  }

  /**
   * Removes a retired attempt's invoice at its provider (#228, V1). Run by
   * `payments.remove_retired_invoice` for each `payment.failed`, after the retirement committed,
   * so no request waits for the provider. Idempotent. Does nothing for an attempt that was not
   * retired (declined, provider failure), one paid after all, or one that never got an invoice;
   * LiqPay's removal is a no-op, as its page closes at `expired_date`.
   *
   * Throws, for the job to retry from 10 s, while the provider may still answer: an attempt
   * retired while its own provider call ran gets its reference only when that call returns
   * (#181 G7, #228 Q2), and a provider that did not answer may next time (Q3). A refusal ends it
   * with a warning: the page still closes at `expires_at`, and reconciliation keeps asking about
   * it, so a payment there is still found.
   */
  async removeRetiredInvoice(paymentId: string): Promise<'removed' | 'skipped' | 'refused'> {
    const [row] = await this.db
      .select({
        provider: payments.provider,
        ref: payments.providerRef,
        status: payments.status,
        failureReason: payments.failureReason,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(eq(payments.id, paymentId));
    if (
      row === undefined ||
      row.provider === 'nova_poshta' ||
      row.status !== 'failed' ||
      !isRetireReason(row.failureReason)
    ) {
      return 'skipped';
    }
    if (row.ref === null) {
      // Its provider call may still be running: wait for the reference it stores (#228, Q2).
      if (Date.now() - row.createdAt.getTime() < PROVIDER_CALL_GRACE_MS) {
        throw new Error('Retired attempt has no provider reference yet; trying again');
      }
      return 'skipped';
    }
    const client = this.providers.get(row.provider);
    if (client === undefined) {
      // As for reconciliation (#185, J3): the worker lacks this provider's credentials.
      this.logger.error(
        { paymentId, provider: row.provider },
        'Retired invoice cannot be removed: no credentials for its provider in this process',
      );
      return 'skipped';
    }
    try {
      await client.cancelUnpaid(row.ref);
      return 'removed';
    } catch (error) {
      if (error instanceof PaymentProviderError && !error.retryable) {
        // Paid or removed already, say: nothing to retry (#228, Q3).
        this.logger.warn(
          { err: error, paymentId, provider: row.provider },
          'Provider refused to remove a retired invoice',
        );
        return 'refused';
      }
      throw error;
    }
  }

  /** An order's payments, oldest first, as staff see them (#247). */
  /** What a fiscal receipt needs from a payment (ADR 0021, #259); undefined if there is none. */
  /**
   * Our side of the daily payout check (#297): the provider's payments we marked succeeded and
   * have not refunded, timed by the provider's own time (our record's time when it gave none). One
   * refunded by bank transfer still counts: the provider kept that money (#484 X7). `refunding`: a
   * card refund is under way, so the provider may list the payment either way.
   */
  async settledForPayout(
    provider: CardPaymentProvider,
    from: Date,
    to: Date,
  ): Promise<
    { paymentId: string; orderId: string; amount: number; at: Date; refunding: boolean }[]
  > {
    const at = sql<Date>`coalesce(${payments.providerModifiedAt}, ${payments.updatedAt})`;
    const rows = await this.db
      .select({
        paymentId: payments.id,
        orderId: payments.orderId,
        amount: payments.amount,
        at,
        openRefund: refunds.id,
      })
      .from(payments)
      // At most one row: a payment has one refund that is not failed.
      .leftJoin(
        refunds,
        and(
          eq(refunds.paymentId, payments.id),
          eq(refunds.method, 'provider'),
          inArray(refunds.status, ['pending', 'processing']),
        ),
      )
      .where(
        and(
          eq(payments.provider, provider),
          eq(payments.status, 'succeeded'),
          sql`${at} >= ${from}`,
          sql`${at} < ${to}`,
          sql`NOT EXISTS (SELECT 1 FROM ${refunds} done WHERE done.payment_id = ${payments.id} AND done.method = 'provider' AND done.status = 'succeeded')`,
        ),
      );
    return rows.map(({ openRefund, ...row }) => ({
      ...row,
      at: new Date(row.at),
      refunding: openRefund !== null,
    }));
  }

  /** The order of each payment ID we know, for the payout alert (#297). */
  async ordersOfPayments(paymentIds: readonly string[]): Promise<Map<string, string>> {
    const ids = paymentIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: payments.id, orderId: payments.orderId })
      .from(payments)
      .where(inArray(payments.id, ids));
    return new Map(rows.map((row) => [row.id, row.orderId]));
  }

  /** Card payments that succeeded in this time, excess ones included, for missing receipts (#472). */
  async cardPaymentsSucceeded(from: Date, to: Date): Promise<string[]> {
    const rows = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.method, 'card'),
          eq(payments.status, 'succeeded'),
          gt(payments.updatedAt, from),
          lt(payments.updatedAt, to),
        ),
      )
      .orderBy(asc(payments.updatedAt), asc(payments.id));
    return rows.map((row) => row.id);
  }

  async paymentForReceipt(paymentId: string): Promise<PaymentForReceipt | undefined> {
    const [row] = await this.db
      .select({
        id: payments.id,
        orderId: payments.orderId,
        method: payments.method,
        status: payments.status,
        amount: payments.amount,
        excessReason: payments.excessReason,
      })
      .from(payments)
      .where(eq(payments.id, paymentId));
    return row;
  }

  /** Which of these payments succeeded. */
  async succeededAmong(paymentIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(and(inArray(payments.id, [...paymentIds]), eq(payments.status, 'succeeded')));
    return new Set(rows.map((row) => row.id));
  }

  async paymentsForOrder(orderId: string, executor: DbExecutor = this.db): Promise<AdminPayment[]> {
    const rows = await executor
      .select({
        id: payments.id,
        method: payments.method,
        provider: payments.provider,
        status: payments.status,
        amount: payments.amount,
        currency: payments.currency,
        providerRef: payments.providerRef,
        excessReason: payments.excessReason,
        failureReason: payments.failureReason,
        createdAt: payments.createdAt,
        settledAt: payments.settledAt,
      })
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(asc(payments.createdAt), asc(payments.id));
    return rows.map(({ amount, currency, createdAt, settledAt, ...row }) => ({
      ...row,
      amount: { amount, currency },
      createdAt: createdAt.toISOString(),
      settledAt: settledAt?.toISOString() ?? null,
    }));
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
   *
   * Stops starting checks once `budgetMs` has passed, after at least one per query, and the next
   * pass continues after the last attempt checked, so a provider that hangs cannot keep a pass
   * running past a deploy's stop timeout or starve the newer attempts (#228, B2).
   */
  async reconcileOpenAttempts(
    now: Date,
    budgetMs: number = RECONCILE_BUDGET_MS,
  ): Promise<ReconcileSummary> {
    const summary: MutableSummary = {
      checked: 0,
      failedChecks: 0,
      unconfirmed: 0,
      unreachable: 0,
      stuck: 0,
      stopped: false,
    };
    const deadline = Date.now() + budgetMs;
    const outOfTime = () => Date.now() >= deadline;
    const startedBefore = new Date(now.getTime() - RECONCILE_AFTER_MS);

    // By ID: UUIDv7 follows creation order, and unlike `created_at` (microseconds) it pages
    // exactly from a value read back into JavaScript.
    const open = await this.checkInTurn(
      this.cursor.open,
      (after, upTo) =>
        this.db
          .select(ATTEMPT_TO_CHECK)
          .from(payments)
          .where(
            and(
              eq(payments.method, 'card'),
              inArray(payments.status, ['created', 'processing']),
              lt(payments.createdAt, startedBefore),
              after === undefined ? undefined : gt(payments.id, after),
              upTo === undefined ? undefined : lte(payments.id, upTo),
            ),
          )
          .orderBy(asc(payments.id))
          .limit(RECONCILE_BATCH),
      (attempt) => attempt.id,
      async (attempt) => {
        if (
          attempt.expiresAt !== null &&
          now.getTime() - attempt.expiresAt.getTime() > STUCK_AFTER_MS
        ) {
          // No final status long after the page closed (#228, V2): a person must look.
          summary.stuck += 1;
          this.logger.error(
            { paymentId: attempt.id, provider: attempt.provider },
            'Payment attempt still open an hour after its page closed',
          );
        }
        await this.reconcileOne(attempt, now, summary);
      },
      outOfTime,
    );
    this.cursor.open = open.next;

    // Failed attempts whose provider page may still have been paid until it closed: retired ones
    // (removing an invoice is best effort, and LiqPay cannot remove one, #181 G2), and declined
    // ones, where the customer may have tried another card on the same page (#198 L4).
    const closed = await this.checkInTurn(
      this.cursor.closed,
      (after, upTo) =>
        this.db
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
              upTo === undefined
                ? undefined
                : sql`(${payments.expiresAt}, ${payments.id}) <= (${upTo.expiresAt}, ${upTo.id})`,
            ),
          )
          .orderBy(asc(payments.expiresAt), asc(payments.id))
          .limit(RECONCILE_BATCH),
      // A failed card attempt always has `expires_at` (payments_card_shape).
      (attempt) => ({ expiresAt: attempt.expiresAt ?? new Date(0), id: attempt.id }),
      (attempt) => this.reconcileOne(attempt, now, summary),
      outOfTime,
    );
    this.cursor.closed = closed.next;
    summary.stopped = open.stopped || closed.stopped;
    return summary;
  }

  /**
   * Looks for payments refunded in the provider's cabinet whose webhook was lost (#472 T8). Each is
   * asked about by its own status, the one answer both providers document for a refund (ADR 0022).
   * A reversal goes the webhook's way, so the two together still make one refund; any other answer,
   * or none, changes nothing. Newest first, as their orders may still be sent. Stops at `limits`,
   * and the next look goes on from there.
   */
  async findOutsideRefunds(
    now: Date,
    limits: { readonly budgetMs?: number; readonly maxChecks?: number } = {},
  ): Promise<OutsideRefundSummary> {
    const { budgetMs, maxChecks } = { ...OUTSIDE_REFUND_LIMITS, ...limits };
    const deadline = Date.now() + budgetMs;
    const summary = { checked: 0, failedChecks: 0, found: 0 };
    const oldest = lowestUuidv7(new Date(now.getTime() - OUTSIDE_REFUND_DAYS * 24 * 3_600_000));
    const { next, stopped } = await this.checkInTurn(
      this.cursor.paid,
      (after, upTo) =>
        this.db
          .select(ATTEMPT_TO_CHECK)
          .from(payments)
          .where(
            and(
              // By ID, so by when the attempt started: a range on the primary key.
              gte(payments.id, oldest),
              after === undefined ? undefined : lt(payments.id, after),
              upTo === undefined ? undefined : gte(payments.id, upTo),
              eq(payments.status, 'succeeded'),
              inArray(payments.provider, [...this.providers.keys()]),
              // A card refund that is done needs no look, and an open one has its own job.
              notExists(
                this.db
                  .select({ id: refunds.id })
                  .from(refunds)
                  .where(
                    and(
                      eq(refunds.paymentId, payments.id),
                      eq(refunds.method, 'provider'),
                      ne(refunds.status, 'failed'),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(desc(payments.id))
          .limit(RECONCILE_BATCH),
      (payment) => payment.id,
      async (payment) => {
        try {
          if (await this.refundedOutside(payment)) summary.found += 1;
          summary.checked += 1;
        } catch (error) {
          summary.failedChecks += 1;
          this.logger.warn({ err: error, paymentId: payment.id }, 'Refund check failed');
        }
      },
      () => Date.now() >= deadline || summary.checked + summary.failedChecks >= maxChecks,
    );
    this.cursor.paid = next;
    return { ...summary, stopped };
  }

  /** Asks the provider whether it returned this payment, and records it if so. */
  private async refundedOutside(payment: AttemptToCheck): Promise<boolean> {
    const client =
      payment.provider === 'nova_poshta' ? undefined : this.providers.get(payment.provider);
    if (client === undefined || payment.providerRef === null) return false;
    const update = await client.fetchStatus({
      providerRef: payment.providerRef,
      expiresAt: payment.expiresAt,
    });
    if (update?.status !== 'reversed' && update?.partlyReversed !== true) return false;
    return (await this.applyUpdate(update)) === 'applied';
  }

  /**
   * Visits the attempts a query returns, in key order, starting after `cursor` and wrapping
   * round to the start once, so each is reached in turn across passes (#228, B2). Stops before
   * the next attempt once `outOfTime()` says so, but always visits at least one, so every query
   * makes progress. Returns where to start next time: undefined after a full round.
   */
  private async checkInTurn<K>(
    cursor: K | undefined,
    readPage: (after: K | undefined, upTo: K | undefined) => Promise<AttemptToCheck[]>,
    keyOf: (attempt: AttemptToCheck) => K,
    visit: (attempt: AttemptToCheck) => Promise<void>,
    outOfTime: () => boolean,
  ): Promise<{ readonly next: K | undefined; readonly stopped: boolean }> {
    let after = cursor;
    // Without a cursor the first round is the whole round.
    let wrapped = cursor === undefined;
    let visited = 0;
    for (;;) {
      const page = await readPage(after, wrapped ? cursor : undefined);
      for (const attempt of page) {
        if (visited > 0 && outOfTime()) return { next: after, stopped: true };
        await visit(attempt);
        visited += 1;
        after = keyOf(attempt);
      }
      if (page.length < RECONCILE_BATCH) {
        if (wrapped) return { next: undefined, stopped: false };
        wrapped = true;
        after = undefined;
      }
    }
  }

  /** Asks the provider about one attempt and applies the answer; counts what happened. */
  private async reconcileOne(
    attempt: AttemptToCheck,
    now: Date,
    summary: MutableSummary,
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
  ): Promise<PaymentRow> {
    await this.lockOrderPayments(orderId, tx);
    await this.retireOpenAttempts(orderId, 'replaced', tx);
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
    return payment;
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

/** Below every UUIDv7 made from `at` on: its first 48 bits are the time in milliseconds. */
function lowestUuidv7(at: Date): string {
  const time = at.getTime().toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-0000-0000-000000000000`;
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

/**
 * Kopiykas the provider says it took, or null when that is not a sum we can record: LiqPay's
 * unreadable amount, or another currency.
 */
function takenAmount(update: ProviderUpdate): number | null {
  return update.currency === CURRENCY && Number.isSafeInteger(update.amount) && update.amount > 0
    ? update.amount
    : null;
}

/**
 * Older than what we have, or as old and not later in the lifecycle (#181, G3). Never a first
 * success, whatever its time: money taken is always recorded (ADR 0019). LiqPay may date one
 * before the decline or expiry we already have (#484 X2).
 */
function isStale(update: ProviderUpdate, payment: PaymentRow): boolean {
  if (update.status === 'succeeded' && payment.status !== 'succeeded') return false;
  const known = payment.providerModifiedAt;
  if (known === null || update.modifiedAt > known) return false;
  if (update.modifiedAt < known || update.status === 'ignored' || update.status === 'reversed') {
    return true;
  }
  return STATUS_RANK[update.status] <= STATUS_RANK[payment.status];
}
