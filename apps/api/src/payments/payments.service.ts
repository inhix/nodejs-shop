import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { CardPaymentProvider, PaymentAttempt } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OrdersService } from '../orders/orders.service.js';
import { hashSecretToken } from '../platform/secret-token.js';
import { PAYMENT_PROVIDERS } from './payment-provider.js';
import type { PaymentProviders } from './payment-provider.js';
import { payments } from './payments.schema.js';

/** ADR 0019: a new attempt needs this much of the order's payment window left. */
export const MIN_PAYMENT_WINDOW_MS = 5 * 60 * 1000;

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

const CURRENCY = 'UAH';

const conflict = (code: string, detail: string) =>
  new ProblemException(HttpStatus.CONFLICT, { code, detail });

const providerUnavailable = () =>
  new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'provider_unavailable',
    detail:
      'The payment provider did not answer; nothing was charged. Try again, or choose another.',
  });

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
    @Inject(PAYMENT_URLS) private readonly urls: PaymentUrls | undefined,
  ) {}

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
    if (earlier !== undefined) return this.replay(earlier);

    if (order.status !== 'pending_payment') {
      throw conflict('order_not_payable', 'This order is not waiting for a card payment.');
    }
    const client = this.providers.get(provider);
    if (client === undefined || this.urls === undefined) {
      throw conflict('provider_not_enabled', 'This payment provider is not offered.');
    }
    const dueAt = order.paymentDueAt;
    if (dueAt === null || dueAt.getTime() - Date.now() < MIN_PAYMENT_WINDOW_MS) {
      throw conflict(
        'payment_window_closing',
        'The time to pay this order is about to run out. Place the order again.',
      );
    }
    const expiresAt = new Date(dueAt.getTime() - MIN_PAYMENT_WINDOW_MS);

    let created: { payment: PaymentRow; retired: { provider: string; ref: string }[] };
    try {
      created = await this.db.transaction((tx) =>
        this.insertAttempt(order.id, order.totalAmount, provider, key, expiresAt, tx),
      );
    } catch (error) {
      // The same attempt sent twice at once: the other request inserted it first.
      if (isUniqueViolation(error, 'payments_idempotency_key_unique')) {
        const row = await this.byKey(key);
        if (row !== undefined) return this.replay(row);
      }
      throw error;
    }

    // ADR 0019: retire the earlier unpaid invoice; if that fails it still expires on its own.
    for (const { provider: name, ref } of created.retired) {
      await this.providers
        .get(name as CardPaymentProvider)
        ?.cancelUnpaid(ref)
        .catch((error: unknown) => {
          this.logger.warn({ err: error, provider: name }, 'Could not retire an earlier invoice');
        });
    }

    const { payment } = created;
    try {
      const result = await client.createPayment({
        paymentId: payment.id,
        orderNumber: order.number,
        amount: payment.amount,
        expiresAt,
        returnUrl: `${this.urls.storefrontUrl}/orders/${order.id}`,
        webhookUrl: `${this.urls.publicApiUrl}/webhooks/${provider}`,
        locale: order.locale,
      });
      const [updated] = await this.db
        .update(payments)
        .set({ providerRef: result.providerRef, paymentAction: result.action })
        .where(eq(payments.id, payment.id))
        .returning();
      if (updated === undefined) throw new Error('Payment row vanished');
      return toAttempt(updated);
    } catch (error) {
      this.logger.warn({ err: error, provider, paymentId: payment.id }, 'Payment provider failed');
      await this.db
        .update(payments)
        .set({ status: 'failed', failureReason: 'provider_unavailable' })
        .where(eq(payments.id, payment.id));
      throw providerUnavailable();
    }
  }

  /**
   * In one transaction, under a lock on the order's attempts: refuses while one is being
   * processed, retires unpaid ones, and inserts the new attempt.
   */
  private async insertAttempt(
    orderId: string,
    amount: number,
    provider: CardPaymentProvider,
    key: string,
    expiresAt: Date,
    tx: Transaction,
  ) {
    // Two attempts for one order at once: they take turns (the order row belongs to orders).
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pay:${orderId}`}, 0))`);
    const open = await tx
      .select({
        id: payments.id,
        status: payments.status,
        provider: payments.provider,
        ref: payments.providerRef,
      })
      .from(payments)
      .where(
        and(eq(payments.orderId, orderId), inArray(payments.status, ['created', 'processing'])),
      );
    if (open.some((row) => row.status === 'processing')) {
      // The customer may be on that attempt's 3-D Secure page right now (ADR 0019).
      throw conflict(
        'payment_in_progress',
        'A payment for this order is being processed. Wait a moment and check the order.',
      );
    }
    if (open.length > 0) {
      await tx
        .update(payments)
        .set({ status: 'failed', failureReason: 'replaced' })
        .where(
          inArray(
            payments.id,
            open.map((row) => row.id),
          ),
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
    const retired = open.flatMap((row) =>
      row.ref === null ? [] : [{ provider: row.provider, ref: row.ref }],
    );
    return { payment, retired };
  }

  private async byKey(key: string): Promise<PaymentRow | undefined> {
    const [row] = await this.db.select().from(payments).where(eq(payments.idempotencyKey, key));
    return row;
  }

  /** The earlier attempt for a repeated key; one that failed at the provider fails the same way. */
  private replay(row: PaymentRow): PaymentAttempt {
    if (row.paymentAction === null) throw providerUnavailable();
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
