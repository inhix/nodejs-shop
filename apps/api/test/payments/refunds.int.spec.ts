import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { PaymentMethod } from '@shop/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { PaymentProviderError } from '../../src/payments/payment-provider.js';
import type {
  PaymentProvider,
  ProviderUpdate,
  RefundRequestState,
  RefundResult,
} from '../../src/payments/payment-provider.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { RefundExcessJob } from '../../src/payments/refund-excess.job.js';
import { RefundJob } from '../../src/payments/refund.job.js';
import { refusedRefund, RefundsService } from '../../src/payments/refunds.service.js';
import { RequestRefundJob } from '../../src/payments/request-refund.job.js';
import type { Transaction } from '../../src/database/drizzle.js';
import { users } from '../../src/users/users.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { waitForLockWaiters } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const TOTAL = 90_000;

/** A monobank client whose answers each test scripts; it counts refund calls. */
class FakeMonobank implements Pick<PaymentProvider, 'name' | 'fetchStatus' | 'refund'> {
  readonly name = 'monobank' as const;
  /** What the status check reports about a payment. */
  status: 'success' | 'reversed' | 'down' | 'refuses' = 'success';
  /** Its `cancelList`. */
  refundRequests: RefundRequestState[] = [];
  /** Only a part of the payment went back. */
  partlyReversed = false;
  /** A `reversed` that says the money comes from later payments (LiqPay). */
  fromFutureIncome = false;
  /** The payments whose status was asked for, in order. */
  statusCalls: string[] = [];
  /** What `refund` does. */
  answer: RefundResult | 'down' | 'refused' = {
    status: 'succeeded',
    modifiedAt: new Date('2026-12-16T10:00:00Z'),
    failureReason: null,
  };
  /** The payment is reversed by the time the provider refuses (an earlier send got through). */
  reversedOnRefusal = false;
  refundCalls: { providerRef: string; amount: number; refundId: string }[] = [];
  /** Runs while a status check is in flight: lets a test deliver a webhook at that moment. */
  duringStatusCheck: (() => Promise<unknown>) | undefined;
  /** Runs before `refund` answers. */
  duringRefund: (() => Promise<unknown>) | undefined;

  async fetchStatus(attempt: { providerRef: string }): Promise<ProviderUpdate | null> {
    this.statusCalls.push(attempt.providerRef);
    await this.duringStatusCheck?.();
    if (this.status === 'down') {
      throw new PaymentProviderError('monobank', 'down', { retryable: true });
    }
    if (this.status === 'refuses') throw new PaymentProviderError('monobank', 'HTTP 403');
    return {
      provider: 'monobank',
      providerRef: 'x',
      status: this.partlyReversed
        ? 'ignored'
        : this.status === 'reversed'
          ? 'reversed'
          : 'succeeded',
      partlyReversed: this.partlyReversed,
      fromFutureIncome: this.fromFutureIncome,
      modifiedAt: new Date('2026-12-16T09:00:00Z'),
      amount: TOTAL,
      currency: 'UAH',
      failureReason: null,
      refundRequests: this.refundRequests,
      dedupKey: randomUUID(),
      payload: {},
    };
  }

  async refund(
    payment: { providerRef: string; amount: number },
    refundId: string,
  ): Promise<RefundResult> {
    this.refundCalls.push({ ...payment, refundId });
    await this.duringRefund?.();
    if (this.answer === 'down') {
      throw new PaymentProviderError('monobank', 'down', { retryable: true });
    }
    if (this.answer === 'refused') {
      if (this.reversedOnRefusal) this.status = 'reversed';
      throw new PaymentProviderError('monobank', 'HTTP 400 BAD_REQUEST');
    }
    return this.answer;
  }
}

describe('refunds (real Postgres, fake provider)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let monobank: FakeMonobank;
  let service: RefundsService;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    monobank = new FakeMonobank();
    service = new RefundsService(
      database.db,
      app.get(OrdersService),
      app.get(OutboxService),
      new Map([['monobank', monobank as unknown as PaymentProvider]]),
    );
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  /**
   * A paid order (card: a succeeded monobank payment), then cancelled into `refund_pending`; or a
   * card order that went all the way to `completed`.
   */
  async function waitingForRefund(
    paymentMethod: PaymentMethod = 'card',
    completed = false,
  ): Promise<{ orderId: string; paymentId: string; providerRef: string }> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: TOTAL })
      .returning();
    const providerRef = `inv-${randomUUID()}`;
    return database.db.transaction(async (tx) => {
      const ordersService = app.get(OrdersService);
      const order = await ordersService.placeOrder(
        {
          userId: null,
          paymentMethod,
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          locale: 'uk',
          lines: [
            {
              variantId: variant?.id ?? '',
              productName: { uk: 'Кеди' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: TOTAL,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 1_800_000) : null,
        },
        tx,
      );
      if (paymentMethod === 'card') {
        await tx.insert(payments).values({
          orderId: order.id,
          method: 'card',
          provider: 'monobank',
          providerRef,
          status: 'succeeded',
          amount: TOTAL,
          currency: 'UAH',
          idempotencyKey: randomUUID(),
          expiresAt: new Date(Date.now() + 1_200_000),
        });
      } else {
        await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
      }
      const steps =
        paymentMethod === 'card'
          ? [
              {
                type: 'payment_succeeded',
                actor: 'system',
                amount: TOTAL,
                currency: 'UAH',
              } as const,
              ...(completed
                ? ([
                    { type: 'fulfilment_started', actor: 'staff' },
                    { type: 'parcel_accepted', actor: 'system' },
                    { type: 'parcel_delivered', actor: 'system' },
                    { type: 'return_period_ended', actor: 'system' },
                  ] as const)
                : ([{ type: 'cancel_requested', actor: 'staff' }] as const)),
            ]
          : [
              { type: 'fulfilment_started', actor: 'staff' } as const,
              { type: 'parcel_accepted', actor: 'system' } as const,
              { type: 'parcel_delivered', actor: 'system' } as const,
              { type: 'return_received', actor: 'staff' } as const,
            ];
      for (const step of steps) {
        const result = await ordersService.applyEvent(order.id, step, null, tx);
        if (!result.ok) throw new Error(`setup: ${step.type} refused`);
        // The parcel was collected: so was its cash (#253).
        if (step.type === 'parcel_delivered') {
          await app.get(PaymentsService).markCodCollected(order.id, tx);
        }
      }
      const [payment] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.orderId, order.id));
      return { orderId: order.id, paymentId: payment?.id ?? '', providerRef };
    });
  }

  async function refundsOf(orderId: string) {
    return database.db.select().from(refunds).where(eq(refunds.orderId, orderId));
  }

  async function orderStatus(orderId: string) {
    const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
    return row?.status;
  }

  async function eventsOf(refundId: string) {
    const rows = await database.db
      .select({ type: outboxEvents.eventType })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, refundId))
      .orderBy(outboxEvents.id);
    return rows.map((row) => row.type);
  }

  /** What staff are emailed about: money on the card although a transfer was to return it. */
  async function returnedToCard(transferId: string | undefined) {
    const rows = await database.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, transferId ?? ''),
          eq(outboxEvents.eventType, 'refund.returned_to_card'),
        ),
      );
    return rows.map((row) => row.payload);
  }

  it('creates one full card refund per order and announces it; a repeat creates none', async () => {
    const order = await waitingForRefund();

    expect(await service.requestForOrder(order.orderId)).toBe(true);
    expect(await service.requestForOrder(order.orderId)).toBe(false);

    const [refund, ...others] = await refundsOf(order.orderId);
    expect(others).toEqual([]);
    expect(refund).toMatchObject({
      paymentId: order.paymentId,
      reason: 'order',
      method: 'provider',
      status: 'pending',
      amount: TOTAL,
      currency: 'UAH',
    });
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested']);
  });

  it('refunds through the provider, then completes the order in the same step', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);

    expect(await service.process(refund?.id ?? '')).toBe('succeeded');

    expect(monobank.refundCalls).toEqual([
      { providerRef: order.providerRef, amount: TOTAL, refundId: refund?.id },
    ]);
    expect((await refundsOf(order.orderId))[0]?.status).toBe('succeeded');
    expect(await orderStatus(order.orderId)).toBe('refunded');
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested', 'refund.succeeded']);
    // Settled: a repeat of the job does nothing.
    expect(await service.process(refund?.id ?? '')).toBe('done');
    expect(monobank.refundCalls).toHaveLength(1);
  });

  it('waits on processing; the reversed webhook then confirms it', async () => {
    const order = await waitingForRefund();
    monobank.answer = { status: 'processing', modifiedAt: null, failureReason: null };
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);

    expect(await service.process(refund?.id ?? '')).toBe('processing');
    expect((await refundsOf(order.orderId))[0]?.status).toBe('processing');
    expect(await orderStatus(order.orderId)).toBe('refund_pending');

    const outcome = await app.get(PaymentsService).applyUpdate({
      provider: 'monobank',
      providerRef: order.providerRef,
      status: 'reversed',
      modifiedAt: new Date(),
      amount: TOTAL,
      currency: 'UAH',
      failureReason: null,
      dedupKey: `${order.providerRef}:reversed`,
      payload: {},
    });

    expect(outcome).toBe('applied');
    const after = await refundsOf(order.orderId);
    expect(after).toMatchObject([{ id: refund?.id, reason: 'order', status: 'succeeded' }]);
    expect(await orderStatus(order.orderId)).toBe('refunded');
  });

  it('never refunds twice: a payment already reversed is only settled', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    monobank.status = 'reversed';

    expect(await service.process(refund?.id ?? '')).toBe('succeeded');

    expect(monobank.refundCalls).toEqual([]);
    expect(await orderStatus(order.orderId)).toBe('refunded');
  });

  describe("the bank's own list of refund requests (#484)", () => {
    async function requested() {
      const order = await waitingForRefund();
      await service.requestForOrder(order.orderId);
      const [refund] = await refundsOf(order.orderId);
      return { ...order, refundId: refund?.id ?? '' };
    }

    it('does not send a refund again whose answer was lost (#472 T7)', async () => {
      const { refundId, orderId } = await requested();
      monobank.refundRequests = [{ refundId, status: 'processing' }];

      expect(await service.process(refundId)).toBe('processing');

      expect(monobank.refundCalls).toEqual([]);
      expect(await refundsOf(orderId)).toMatchObject([{ status: 'processing' }]);
    });

    it('does not call a refund refused while the bank still runs it (#472 T7)', async () => {
      const { refundId, orderId } = await requested();
      monobank.answer = 'refused';
      monobank.duringStatusCheck = () => {
        if (monobank.refundCalls.length > 0) {
          monobank.refundRequests = [{ refundId, status: 'processing' }];
        }
        return Promise.resolve();
      };

      expect(await service.process(refundId)).toBe('processing');

      expect(await refundsOf(orderId)).toMatchObject([{ status: 'processing' }]);
      expect(await eventsOf(refundId)).toEqual(['refund.requested']);
    });

    it('notices a refund accepted first and refused by the bank later (#423)', async () => {
      const { refundId, orderId } = await requested();
      monobank.answer = { status: 'processing', modifiedAt: null, failureReason: null };
      expect(await service.process(refundId)).toBe('processing');
      monobank.refundRequests = [{ refundId, status: 'failed' }];

      await service.reconcile(new Date(Date.now() + 10 * 60_000));

      expect(await refundsOf(orderId)).toMatchObject([
        { status: 'failed', failureReason: 'failure' },
      ]);
      expect(await eventsOf(refundId)).toEqual(['refund.requested', 'refund.failed']);
      expect(refusedRefund(await service.refundsForOrder(orderId))?.id).toBe(refundId);
    });
  });

  it('sends a refund once when two runs process it at the same time', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    const refundId = refund?.id ?? '';
    // A second run (a stalled job's re-run, or the hourly catch-up) starts while the first is
    // asking monobank; a second `invoice/cancel` would be refused.
    let second: Promise<string> | undefined;
    monobank.duringStatusCheck = async () => {
      if (second !== undefined) return;
      second = service.process(refundId);
      await second;
    };

    const first = await service.process(refundId);

    expect([first, await second]).toEqual(['succeeded', 'in_flight']);
    expect(monobank.refundCalls).toHaveLength(1);
    expect(await refundsOf(order.orderId)).toMatchObject([{ status: 'succeeded' }]);
    expect(await orderStatus(order.orderId)).toBe('refunded');
    expect(await eventsOf(refundId)).toEqual(['refund.requested', 'refund.succeeded']);
  });

  it('lets another run send a refund whose claim lapsed (its run died)', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    await database.db
      .update(refunds)
      .set({ lastCheckedAt: sql`now() - interval '1 minute'` })
      .where(eq(refunds.id, refund?.id ?? ''));
    expect(await service.process(refund?.id ?? '')).toBe('in_flight');

    await database.db
      .update(refunds)
      .set({ lastCheckedAt: sql`now() - interval '3 minutes'` })
      .where(eq(refunds.id, refund?.id ?? ''));

    expect(await service.process(refund?.id ?? '')).toBe('succeeded');
    expect(monobank.refundCalls).toHaveLength(1);
  });

  it('settles, not fails, a refund the provider refuses because the payment is already reversed', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    monobank.answer = 'refused';
    monobank.reversedOnRefusal = true;

    expect(await service.process(refund?.id ?? '')).toBe('succeeded');

    expect(await refundsOf(order.orderId)).toMatchObject([
      { status: 'succeeded', failureReason: null },
    ]);
    expect(await orderStatus(order.orderId)).toBe('refunded');
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested', 'refund.succeeded']);
  });

  it('settles once when the webhook and the job confirm the same refund together', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    monobank.status = 'reversed';
    // The webhook lands while the job is asking monobank: both see the payment reversed.
    monobank.duringStatusCheck = () =>
      app.get(PaymentsService).applyUpdate({
        provider: 'monobank',
        providerRef: order.providerRef,
        status: 'reversed',
        modifiedAt: new Date(),
        amount: TOTAL,
        currency: 'UAH',
        failureReason: null,
        dedupKey: `${order.providerRef}:reversed:race`,
        payload: {},
      });

    await service.process(refund?.id ?? '');

    expect(await orderStatus(order.orderId)).toBe('refunded');
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested', 'refund.succeeded']);
    expect(await refundsOf(order.orderId)).toHaveLength(1);
  });

  it('retries while the provider is down; a refusal fails the refund and frees the payment', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    const job = new RefundJob(service);
    const envelope = {
      eventId: randomUUID(),
      type: 'refund.requested',
      aggregateType: 'refund',
      aggregateId: refund?.id ?? '',
      occurredAt: new Date().toISOString(),
      payload: {
        refundId: refund?.id ?? '',
        orderId: order.orderId,
        paymentId: order.paymentId,
        reason: 'order' as const,
      },
    };

    monobank.status = 'down';
    await expect(job.handle(envelope)).rejects.toThrow(/not sent yet/);
    monobank.status = 'success';
    monobank.answer = 'down';
    await expect(job.handle(envelope)).rejects.toThrow(/not sent yet/);
    expect((await refundsOf(order.orderId))[0]?.status).toBe('pending');

    monobank.answer = 'refused';
    await job.handle(envelope);

    expect((await refundsOf(order.orderId))[0]).toMatchObject({
      status: 'failed',
      failureReason: expect.stringMatching(/BAD_REQUEST/) as unknown,
    });
    // Staff are alerted through the outbox (#265).
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested', 'refund.failed']);
    expect(await orderStatus(order.orderId)).toBe('refund_pending');
    // A failed refund is a record; the catch-up job may start a new one.
    expect(await service.requestForOrder(order.orderId)).toBe(true);
  });

  it('hands a refund to staff once the provider refused to answer about it for a day (#567)', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    const requestedHoursAgo = (hours: number) =>
      database.db
        .update(refunds)
        .set({ createdAt: sql`now() - make_interval(hours => ${hours})` })
        .where(eq(refunds.id, refund?.id ?? ''));
    monobank.status = 'refuses';

    await requestedHoursAgo(23);
    expect(await service.process(refund?.id ?? '')).toBe('retry');
    monobank.status = 'down';
    await requestedHoursAgo(25);
    // An outage is no refusal, however long.
    expect(await service.process(refund?.id ?? '')).toBe('retry');
    monobank.status = 'refuses';
    expect(await service.process(refund?.id ?? '')).toBe('failed');

    expect(monobank.refundCalls).toEqual([]);
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested', 'refund.failed']);
    // Staff see it, and can send a transfer instead.
    expect(refusedRefund(await service.refundsForOrder(order.orderId))?.id).toBe(refund?.id);
    expect(await service.needingStaff()).toContainEqual(
      expect.objectContaining({ orderId: order.orderId, kind: 'refund_refused' }),
    );

    // The next day's try does not hide it from them for another day.
    expect(await service.requestForOrder(order.orderId)).toBe(true);
    const again = (await refundsOf(order.orderId)).at(-1);
    expect(await service.process(again?.id ?? '')).toBe('failed');
  });

  it('records a COD refund as a bank transfer for staff, without calling a provider', async () => {
    const order = await waitingForRefund('cod');

    expect(await service.requestForOrder(order.orderId)).toBe(true);

    const [refund] = await refundsOf(order.orderId);
    expect(refund).toMatchObject({ method: 'bank_transfer', status: 'pending' });
    expect(await eventsOf(refund?.id ?? '')).toEqual([]);
    expect(await service.process(refund?.id ?? '')).toBe('done');
  });

  it('allows only one live refund per payment', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);

    await expect(
      database.db.insert(refunds).values({
        paymentId: order.paymentId,
        orderId: order.orderId,
        reason: 'manual',
        method: 'provider',
        amount: TOTAL,
        currency: 'UAH',
      }),
    ).rejects.toThrow();
  });

  // The runbook's way after a refund in the provider's cabinet: the order is cancelled afterwards
  // (#433 R1). Its money is already back, so no refund is created and none is sent.
  it('completes an order cancelled after its payment was refunded outside the shop', async () => {
    const order = await waitingForRefund();
    const payment = { id: order.paymentId, orderId: order.orderId, amount: TOTAL, currency: 'UAH' };
    await database.db.transaction((tx) => service.onReversed(payment, new Date(), tx));
    expect(await orderStatus(order.orderId)).toBe('refund_pending');

    expect(await service.requestForOrder(order.orderId)).toBe(false);

    expect(await orderStatus(order.orderId)).toBe('refunded');
    const all = await refundsOf(order.orderId);
    expect(all).toMatchObject([{ reason: 'manual', status: 'succeeded' }]);
    // One `refund.succeeded` only, so one return receipt.
    expect(await eventsOf(all[0]?.id ?? '')).toEqual(['refund.succeeded']);
    // Asked again, nothing changes.
    expect(await service.requestForOrder(order.orderId)).toBe(false);
    expect(await orderStatus(order.orderId)).toBe('refunded');
    expect(monobank.refundCalls).toEqual([]);
  });

  it('catches up an order left waiting after a refund outside the shop', async () => {
    const order = await waitingForRefund();
    const payment = { id: order.paymentId, orderId: order.orderId, amount: TOTAL, currency: 'UAH' };
    await database.db.transaction((tx) => service.onReversed(payment, new Date(), tx));

    await service.requestMissing();

    expect(await orderStatus(order.orderId)).toBe('refunded');
  });

  it('leaves an order waiting while its own refund is still open', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);

    expect(await service.requestForOrder(order.orderId)).toBe(false);

    expect(await orderStatus(order.orderId)).toBe('refund_pending');
  });

  it('catches up: orders waiting without a refund get one, stuck pending ones are re-sent', async () => {
    const waiting = await waitingForRefund();
    const stuck = await waitingForRefund();
    await service.requestForOrder(stuck.orderId);
    await database.db
      .update(refunds)
      .set({ createdAt: sql`now() - interval '2 hours'` })
      .where(eq(refunds.orderId, stuck.orderId));
    const fresh = await waitingForRefund();
    await service.requestForOrder(fresh.orderId);

    const result = await service.requestMissing();

    expect(result.created).toBeGreaterThanOrEqual(1);
    expect(await refundsOf(waiting.orderId)).toMatchObject([{ status: 'pending' }]);
    expect(await refundsOf(stuck.orderId)).toMatchObject([{ status: 'succeeded' }]);
    expect(await refundsOf(fresh.orderId)).toMatchObject([{ status: 'pending' }]);
    expect(monobank.refundCalls.map((call) => call.providerRef)).toContain(stuck.providerRef);
    expect(monobank.refundCalls.map((call) => call.providerRef)).not.toContain(fresh.providerRef);
  });

  /** A second payment for the order, recorded as one to give back. */
  async function payTwice(orderId: string): Promise<{ excessId: string; excessRef: string }> {
    const excessRef = `inv-${randomUUID()}`;
    const [excess] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: excessRef,
        status: 'succeeded',
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 1_200_000),
        excessReason: 'duplicate',
      })
      .returning();
    return { excessId: excess?.id ?? '', excessRef };
  }

  const refundsOfPayment = (paymentId: string) =>
    database.db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, paymentId))
      .orderBy(asc(refunds.createdAt));

  /** The provider refuses the payment's open refund, `hoursAgo` hours ago. */
  async function refuse(paymentId: string, hoursAgo = 0): Promise<void> {
    const open = (await refundsOfPayment(paymentId)).find((row) => row.status === 'pending');
    monobank.answer = 'refused';
    expect(await service.process(open?.id ?? '')).toBe('failed');
    await database.db
      .update(refunds)
      .set({ updatedAt: sql`now() - make_interval(hours => ${hoursAgo})` })
      .where(eq(refunds.id, open?.id ?? ''));
  }

  const statusesOf = async (paymentId: string) =>
    (await refundsOfPayment(paymentId)).map((row) => row.status).sort();

  it('refunds an excess payment through the provider, leaving the order alone (#257)', async () => {
    const order = await waitingForRefund();
    const { excessId, excessRef } = await payTwice(order.orderId);

    expect(await service.requestForExcess(excessId)).toBe(true);
    expect(await service.requestForExcess(excessId)).toBe(false);
    // The order's own payment is not an excess one.
    expect(await service.requestForExcess(order.paymentId)).toBe(false);

    const [refund] = await database.db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, excessId));
    expect(refund).toMatchObject({ reason: 'excess', method: 'provider', status: 'pending' });
    expect(await eventsOf(refund?.id ?? '')).toEqual(['refund.requested']);
    expect(await service.process(refund?.id ?? '')).toBe('succeeded');

    expect(monobank.refundCalls).toEqual([
      { providerRef: excessRef, amount: TOTAL, refundId: refund?.id },
    ]);
    // The order still waits for its own refund.
    expect(await orderStatus(order.orderId)).toBe('refund_pending');
  });

  it('does not ask a provider that refused today again when the event comes a second time', async () => {
    const order = await waitingForRefund();
    const { excessId } = await payTwice(order.orderId);
    const envelope = { eventId: randomUUID(), occurredAt: new Date().toISOString() };
    const refundPending = {
      ...envelope,
      type: 'order.refund_pending',
      aggregateType: 'order',
      aggregateId: order.orderId,
      payload: {
        orderId: order.orderId,
        status: 'refund_pending' as const,
        previousStatus: 'paid' as const,
        paymentMethod: 'card' as const,
      },
    };
    const excess = {
      ...envelope,
      type: 'payment.excess',
      aggregateType: 'payment',
      aggregateId: excessId,
      payload: {
        paymentId: excessId,
        orderId: order.orderId,
        provider: 'monobank' as const,
        excessReason: 'duplicate' as const,
        failureReason: null,
      },
    };
    const events = [
      [order.paymentId, () => new RequestRefundJob(service).handle(refundPending)],
      [excessId, () => new RefundExcessJob(service).handle(excess)],
    ] as const;
    for (const [paymentId, handleEvent] of events) {
      await handleEvent();
      await refuse(paymentId, 23);
      await handleEvent();
      expect(await statusesOf(paymentId)).toEqual(['failed']);

      // A day later it may, as the catch-up job does.
      await database.db
        .update(refunds)
        .set({ updatedAt: sql`now() - interval '25 hours'` })
        .where(eq(refunds.paymentId, paymentId));
      await handleEvent();
      expect(await statusesOf(paymentId)).toEqual(['failed', 'pending']);
    }
  });

  it.each(['order', 'excess', 'transfer'] as const)(
    'waits for an outside refund arriving at the same moment, no deadlock: %s (#472 T16)',
    async (kind) => {
      const order = await waitingForRefund();
      const paymentId =
        kind === 'excess' ? (await payTwice(order.orderId)).excessId : order.paymentId;
      let refusedId = '';
      if (kind === 'transfer') {
        await service.requestForOrder(order.orderId);
        await refuse(order.paymentId, 25);
        refusedId = refusedRefund(await service.refundsForOrder(order.orderId))?.id ?? '';
      }
      const request = () =>
        kind === 'order'
          ? service.requestForOrder(order.orderId)
          : kind === 'excess'
            ? service.requestForExcess(paymentId)
            : database.db.transaction((tx) => service.switchToTransfer(refusedId, tx));

      let requested: Promise<unknown> = Promise.resolve();
      await database.db.transaction(async (tx) => {
        // As `applyUpdate` does: the payment's row, then its refunds.
        const [payment] = await tx
          .select()
          .from(payments)
          .where(eq(payments.id, paymentId))
          .for('update');
        if (payment === undefined) throw new Error('setup: no payment');
        requested = request().catch((error: unknown) => error);
        await waitForLockWaiters(database.db);
        await service.onReversed(payment, new Date(), tx);
      });

      expect(await requested).toBe(kind === 'transfer' ? undefined : false);
      expect(await refundsOfPayment(paymentId)).toMatchObject([{ status: 'succeeded' }]);
    },
  );

  it('after a refusal, the catch-up asks again only a day later (#257)', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refused] = await refundsOf(order.orderId);
    monobank.answer = 'refused';
    expect(await service.process(refused?.id ?? '')).toBe('failed');

    await service.requestMissing();
    expect(await refundsOf(order.orderId)).toHaveLength(1);

    await database.db
      .update(refunds)
      .set({ updatedAt: sql`now() - interval '25 hours'` })
      .where(eq(refunds.id, refused?.id ?? ''));
    await service.requestMissing();

    const after = await refundsOf(order.orderId);
    expect(after.map((row) => row.status).sort()).toEqual(['failed', 'pending']);
  });

  it('asks again once a day for a refused late return, whose order stays completed (#472 T9)', async () => {
    const order = await waitingForRefund('card', true);
    const refundId = await database.db.transaction((tx) =>
      service.requestLateReturn(order.orderId, tx),
    );
    await refuse(order.paymentId);

    await service.requestMissing();
    expect(await refundsOf(order.orderId)).toHaveLength(1);

    await database.db
      .update(refunds)
      .set({ updatedAt: sql`now() - interval '25 hours'` })
      .where(eq(refunds.id, refundId ?? ''));
    await service.requestMissing();
    const [, retry, ...others] = (await refundsOf(order.orderId)).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    expect(others).toEqual([]);
    expect(retry?.status).toBe('pending');

    monobank.answer = { status: 'succeeded', modifiedAt: new Date(), failureReason: null };
    expect(await service.process(retry?.id ?? '')).toBe('succeeded');
    expect(await eventsOf(retry?.id ?? '')).toEqual(['refund.requested', 'refund.succeeded']);
    expect(await orderStatus(order.orderId)).toBe('completed');
    // Given back: nothing is left to ask for.
    await service.requestMissing(new Date(Date.now() + 48 * 60 * 60 * 1000));
    expect(await refundsOf(order.orderId)).toHaveLength(2);
  });

  describe('a refused card refund sent by bank transfer (#472 T1)', () => {
    let staffId: string;
    beforeAll(async () => {
      const [staff] = await database.db
        .insert(users)
        .values({
          email: `staff-${randomUUID()}@example.com`,
          passwordHash: 'x',
          firstName: 'Staff',
          lastName: 'Test',
          role: 'staff',
        })
        .returning();
      staffId = staff?.id ?? '';
    });

    const inTx = <T>(work: (tx: Transaction) => Promise<T>) => database.db.transaction(work);

    /** An order whose card refund the provider refused, long enough ago to be tried again. */
    async function refusedOrder() {
      const order = await waitingForRefund();
      await service.requestForOrder(order.orderId);
      await refuse(order.paymentId, 25);
      const refused = refusedRefund(await service.refundsForOrder(order.orderId));
      return { ...order, refundId: refused?.id ?? '' };
    }

    it('stops the daily retries at once: the money cannot go back both ways', async () => {
      const order = await refusedOrder();
      const transferId = await inTx((tx) => service.switchToTransfer(order.refundId, tx));
      monobank.answer = { status: 'succeeded', modifiedAt: new Date(), failureReason: null };

      await service.requestMissing();
      await service.requestMissing(new Date(Date.now() + 48 * 60 * 60 * 1000));

      // Only the try the provider refused; the runs above also handle other tests' orders.
      expect(
        monobank.refundCalls.filter((call) => call.providerRef === order.providerRef),
      ).toHaveLength(1);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');
      expect(await refundsOfPayment(order.paymentId)).toMatchObject([
        { id: order.refundId, status: 'failed' },
        { id: transferId, method: 'bank_transfer', status: 'pending', amount: TOTAL },
      ]);
    });

    /** The refused refund's transfer, waiting for staff. */
    const transferFor = async (refundId: string) =>
      (await inTx((tx) => service.switchToTransfer(refundId, tx))) ?? '';
    const record = (orderId: string, refundId: string, reference: string | null, by = staffId) =>
      inTx((tx) => service.recordBankTransfer(orderId, { refundId, actorId: by, reference }, tx));

    it('completes the order when staff record the transfer, with one refund.succeeded', async () => {
      const order = await refusedOrder();
      const transferId = await transferFor(order.refundId);

      const recorded = await record(order.orderId, transferId, 'ПН-7');

      expect(recorded).toEqual({ outcome: 'recorded', refundId: transferId });
      expect(await orderStatus(order.orderId)).toBe('refunded');
      expect(await eventsOf(transferId)).toEqual(['refund.succeeded']);
    });

    it('refuses another reference for a recorded transfer, or none by a colleague (#472 T11)', async () => {
      const order = await refusedOrder();
      const id = await transferFor(order.refundId);
      const outcome = async (reference: string | null, by?: string) =>
        (await record(order.orderId, id, reference, by)).outcome;

      expect(await outcome('ПН-1')).toBe('recorded');
      expect(await outcome('ПН-1', randomUUID())).toBe('already_recorded');
      expect(await outcome('ПН-2')).toBe('recorded_differently');
      expect(await outcome(null)).toBe('recorded_differently');
      expect((await refundsOfPayment(order.paymentId)).at(-1)?.reference).toBe('ПН-1');

      const other = await refusedOrder();
      const noNumber = await transferFor(other.refundId);
      await record(other.orderId, noNumber, null);
      expect((await record(other.orderId, noNumber, null)).outcome).toBe('already_recorded');
      expect((await record(other.orderId, noNumber, null, randomUUID())).outcome).toBe(
        'recorded_differently',
      );
    });

    it('records the transfer it is told, when two wait on one order (#484 X4)', async () => {
      const order = await refusedOrder();
      const { excessId } = await payTwice(order.orderId);
      await service.requestForExcess(excessId);
      await refuse(excessId);
      const [refusedExcess] = await refundsOfPayment(excessId);
      const own = await transferFor(order.refundId);
      const excess = await transferFor(refusedExcess?.id ?? '');

      await record(order.orderId, excess, 'ПН-1');
      // A repeat, and an order it does not belong to, leave the other one alone.
      await record(order.orderId, excess, 'ПН-1');
      const elsewhere = await refusedOrder();
      expect((await record(elsewhere.orderId, own, 'ПН-1')).outcome).toBe('nothing_to_record');

      expect(await statusesOf(excessId)).toEqual(['failed', 'succeeded']);
      expect(await statusesOf(order.paymentId)).toEqual(['failed', 'pending']);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');
      expect((await record(order.orderId, own, 'ПН-2')).outcome).toBe('recorded');
      expect(await orderStatus(order.orderId)).toBe('refunded');
    });

    it('leaves the order alone for an excess payment, one refund at a time', async () => {
      const order = await refusedOrder();
      const { excessId } = await payTwice(order.orderId);
      await service.requestForExcess(excessId);
      await refuse(excessId, 25);
      const next = async () => refusedRefund(await service.refundsForOrder(order.orderId));
      expect((await next())?.paymentId).toBe(order.paymentId);
      const own = await transferFor(order.refundId);
      expect(await next()).toBeUndefined();
      await record(order.orderId, own, null);

      const excess = await next();
      expect(excess).toMatchObject({ paymentId: excessId, reason: 'excess' });
      const second = await transferFor(excess?.id ?? '');
      await service.requestMissing();
      expect((await record(order.orderId, second, null)).outcome).toBe('recorded');

      expect(await statusesOf(excessId)).toEqual(['failed', 'succeeded']);
      expect(await next()).toBeUndefined();
    });

    it('does not switch when a retry started first', async () => {
      const order = await refusedOrder();
      await service.requestMissing();

      expect(refusedRefund(await service.refundsForOrder(order.orderId))).toBeUndefined();
      expect(await inTx((tx) => service.switchToTransfer(order.refundId, tx))).toBeUndefined();

      expect(await statusesOf(order.paymentId)).toEqual(['failed', 'pending']);
    });

    it('takes the latest try when the provider refused more than once', async () => {
      const order = await refusedOrder();
      await service.requestMissing();
      await refuse(order.paymentId);

      const refused = refusedRefund(await service.refundsForOrder(order.orderId));

      expect(refused?.id).toBe((await refundsOfPayment(order.paymentId)).at(-1)?.id);
      expect(refused?.id).not.toBe(order.refundId);
    });

    it('settles the refund instead when the money went back after all', async () => {
      const order = await refusedOrder();
      expect(await service.settleIfReversed(order.refundId)).toBe(false);
      monobank.status = 'reversed';

      expect(await service.settleIfReversed(order.refundId)).toBe(true);

      expect(await orderStatus(order.orderId)).toBe('refunded');
      expect(await statusesOf(order.paymentId)).toEqual(['succeeded']);
    });

    it('settles the retry that started while the provider was asked (#567)', async () => {
      const order = await refusedOrder();
      monobank.status = 'reversed';
      monobank.duringStatusCheck = () => service.requestMissing();
      // Only the check made for staff starts the retry; the retry's own finds nothing to do.
      const once = monobank.duringStatusCheck;
      monobank.duringStatusCheck = () => {
        monobank.duringStatusCheck = undefined;
        return once();
      };

      expect(await service.settleIfReversed(order.refundId)).toBe(true);

      expect(await statusesOf(order.paymentId)).toEqual(['failed', 'succeeded']);
      expect(await orderStatus(order.orderId)).toBe('refunded');
    });

    it('throws while the provider does not answer: the money may be on its way', async () => {
      const order = await refusedOrder();
      monobank.status = 'down';

      await expect(service.settleIfReversed(order.refundId)).rejects.toThrow(PaymentProviderError);

      expect(await statusesOf(order.paymentId)).toEqual(['failed']);
    });

    it('throws while a refund runs at the bank, or without credentials (#484 X1)', async () => {
      const order = await refusedOrder();
      for (const status of ['processing', 'succeeded'] as const) {
        monobank.refundRequests = [{ refundId: null, status }];
        await expect(service.settleIfReversed(order.refundId)).rejects.toMatchObject({
          retryable: true,
        });
      }
      // #472 T8: a transfer of the whole amount would pay the returned part twice.
      monobank.refundRequests = [];
      monobank.partlyReversed = true;
      await expect(service.settleIfReversed(order.refundId)).rejects.toMatchObject({
        retryable: true,
      });
      // #472 T6: taken, but still to be paid out.
      monobank.partlyReversed = false;
      monobank.status = 'reversed';
      monobank.fromFutureIncome = true;
      await expect(service.settleIfReversed(order.refundId)).rejects.toMatchObject({
        retryable: true,
      });
      const withoutKeys = new RefundsService(
        database.db,
        app.get(OrdersService),
        app.get(OutboxService),
        new Map(),
      );
      await expect(withoutKeys.settleIfReversed(order.refundId)).rejects.toMatchObject({
        retryable: true,
      });
    });

    it('lets staff go on when the bank refused the refund, or refuses to answer', async () => {
      const order = await refusedOrder();
      monobank.refundRequests = [{ refundId: order.refundId, status: 'failed' }];
      expect(await service.settleIfReversed(order.refundId)).toBe(false);
      monobank.status = 'refuses';
      expect(await service.settleIfReversed(order.refundId)).toBe(false);
    });

    it('tells staff when the money returns to the card after the transfer (#484 X3)', async () => {
      const order = await refusedOrder();
      await record(order.orderId, await transferFor(order.refundId), null);
      const payment = {
        id: order.paymentId,
        orderId: order.orderId,
        amount: TOTAL,
        currency: 'UAH',
      };

      await inTx((tx) => service.onReversed(payment, new Date(), tx));

      expect(await refundsOfPayment(order.paymentId)).toMatchObject([
        { id: order.refundId, status: 'failed' },
        { method: 'bank_transfer', status: 'succeeded' },
      ]);
      const [, transfer] = await refundsOfPayment(order.paymentId);
      expect(await returnedToCard(transfer?.id)).toEqual([
        {
          refundId: transfer?.id,
          orderId: order.orderId,
          paymentId: order.paymentId,
          reason: 'order',
          transfer: 'recorded',
        },
      ]);
    });

    it('records one transfer once when two staff members do it at the same time (TX3)', async () => {
      const order = await refusedOrder();
      const refundId = await transferFor(order.refundId);

      let second: ReturnType<typeof record> | undefined;
      const first = await inTx(async (tx) => {
        const recorded = await service.recordBankTransfer(
          order.orderId,
          { refundId, actorId: staffId, reference: 'ПН-1' },
          tx,
        );
        second = record(order.orderId, refundId, 'ПН-2');
        // Time for the second one to reach the row the first still holds.
        await new Promise((resolve) => setTimeout(resolve, 200));
        return recorded;
      });

      expect([first.outcome, (await second)?.outcome]).toEqual([
        'recorded',
        'recorded_differently',
      ]);
      const [, transfer] = await refundsOfPayment(order.paymentId);
      expect(transfer?.reference).toBe('ПН-1');
      expect(await eventsOf(refundId)).toEqual(['refund.succeeded']);
    });

    it('calls the transfer off when the money returns to the card meanwhile', async () => {
      const order = await refusedOrder();
      const transferId = await inTx((tx) => service.switchToTransfer(order.refundId, tx));
      const payment = {
        id: order.paymentId,
        orderId: order.orderId,
        amount: TOTAL,
        currency: 'UAH',
      };

      await inTx((tx) => service.onReversed(payment, new Date(), tx));

      expect(await refundsOfPayment(order.paymentId)).toMatchObject([
        { id: order.refundId, status: 'succeeded' },
        { id: transferId, status: 'failed', failureReason: 'returned_to_card' },
      ]);
      expect(await orderStatus(order.orderId)).toBe('refunded');
      expect(refusedRefund(await service.refundsForOrder(order.orderId))).toBeUndefined();
      expect(await returnedToCard(transferId)).toMatchObject([{ transfer: 'waiting' }]);

      // The bank reports it again: staff are told once.
      await inTx((tx) => service.onReversed(payment, new Date(), tx));
      expect(await returnedToCard(transferId)).toHaveLength(1);
    });
  });

  it('asks again for a refused excess payment too, once a day, until it is back (#424)', async () => {
    const order = await waitingForRefund();
    const { excessId } = await payTwice(order.orderId);
    await service.requestForExcess(excessId);
    await refuse(excessId, 23);

    await service.requestMissing();
    expect(await statusesOf(excessId)).toEqual(['failed']);

    await database.db
      .update(refunds)
      .set({ updatedAt: sql`now() - interval '25 hours'` })
      .where(eq(refunds.paymentId, excessId));
    await service.requestMissing();
    // The open one counts as asked: the next run adds nothing.
    await service.requestMissing();
    expect(await statusesOf(excessId)).toEqual(['failed', 'pending']);

    const again = (await refundsOfPayment(excessId)).find((row) => row.status === 'pending');
    expect(again).toMatchObject({ reason: 'excess', method: 'provider' });
    expect(await eventsOf(again?.id ?? '')).toEqual(['refund.requested']);
    monobank.answer = { status: 'succeeded', modifiedAt: new Date(), failureReason: null };
    expect(await service.process(again?.id ?? '')).toBe('succeeded');
    await service.requestMissing();
    expect(await statusesOf(excessId)).toEqual(['failed', 'succeeded']);
  });

  it('refunds an excess payment whose event was missed, and no ordinary one (#424)', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const { excessId } = await payTwice(order.orderId);

    await service.requestMissing();

    expect(await statusesOf(excessId)).toEqual(['pending']);
    expect(await refundsOfPayment(order.paymentId)).toHaveLength(1);
  });

  it("an excess refund refused every day does not hold up the order's own refund (#424)", async () => {
    const order = await waitingForRefund();
    const { excessId } = await payTwice(order.orderId);
    await service.requestForOrder(order.orderId);
    await refuse(order.paymentId, 25);
    await service.requestForExcess(excessId);
    await refuse(excessId);

    await service.requestMissing();

    expect(await statusesOf(order.paymentId)).toEqual(['failed', 'pending']);
    expect(await statusesOf(excessId)).toEqual(['failed']);
  });

  it('tries again later while another run holds the refund: that run may have died (#423 M13)', async () => {
    const order = await waitingForRefund();
    await service.requestForOrder(order.orderId);
    const [refund] = await refundsOf(order.orderId);
    const refundId = refund?.id ?? '';
    const run = () =>
      new RefundJob(service).handle({
        eventId: randomUUID(),
        type: 'refund.requested',
        aggregateType: 'refund',
        aggregateId: refundId,
        occurredAt: new Date().toISOString(),
        payload: {
          refundId,
          orderId: order.orderId,
          paymentId: order.paymentId,
          reason: 'order' as const,
        },
      });
    const claimedAgo = (seconds: number) =>
      database.db
        .update(refunds)
        .set({ lastCheckedAt: sql`now() - make_interval(secs => ${seconds})` })
        .where(eq(refunds.id, refundId));

    await claimedAgo(5);
    await expect(run()).rejects.toThrow('held by another run');
    expect(monobank.refundCalls).toEqual([]);

    await claimedAgo(130);
    await run();
    expect(monobank.refundCalls).toHaveLength(1);
    expect(await orderStatus(order.orderId)).toBe('refunded');
  });

  describe('a refund LiqPay pays from later payments (#472 T6)', () => {
    beforeEach(() => {
      monobank.answer = {
        status: 'processing',
        modifiedAt: null,
        failureReason: null,
        fromFutureIncome: true,
      };
    });

    async function requested() {
      const order = await waitingForRefund();
      await service.requestForOrder(order.orderId);
      const [refund] = await refundsOf(order.orderId);
      return { ...order, refundId: refund?.id ?? '' };
    }
    /** What LiqPay's callback does. */
    const callback = (order: { paymentId: string; orderId: string }, fromFutureIncome?: boolean) =>
      database.db.transaction((tx) =>
        service.onReversed(
          { id: order.paymentId, orderId: order.orderId, amount: TOTAL, currency: 'UAH' },
          new Date(),
          tx,
          fromFutureIncome,
        ),
      );
    const WAITING = ['refund.requested', 'refund.waiting_for_income'];

    it('stays open whatever the status says, until the callback confirms it', async () => {
      const order = await requested();
      expect(await service.process(order.refundId)).toBe('processing');

      // LiqPay calls the payment reversed at once; that is not the money.
      monobank.status = 'reversed';
      expect(await service.process(order.refundId)).toBe('processing');
      await database.db
        .update(refunds)
        .set({ lastCheckedAt: sql`now() - interval '2 hours'` })
        .where(eq(refunds.id, order.refundId));
      await service.reconcile();
      await callback(order, true);

      expect(await refundsOf(order.orderId)).toMatchObject([
        { status: 'processing', failureReason: 'from_future_income' },
      ]);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');
      expect(await eventsOf(order.refundId)).toEqual(WAITING);

      await Promise.all([callback(order), callback(order)]);

      expect(await refundsOf(order.orderId)).toMatchObject([
        { status: 'succeeded', failureReason: null },
      ]);
      expect(await orderStatus(order.orderId)).toBe('refunded');
      expect(await eventsOf(order.refundId)).toEqual([...WAITING, 'refund.succeeded']);
      expect(monobank.refundCalls).toHaveLength(1);
    });

    it('is not sent again when its answer was lost', async () => {
      const order = await requested();
      monobank.answer = 'down';
      expect(await service.process(order.refundId)).toBe('retry');
      monobank.status = 'reversed';
      monobank.fromFutureIncome = true;

      expect(await service.process(order.refundId)).toBe('processing');

      expect(monobank.refundCalls).toHaveLength(1);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');
      expect(await eventsOf(order.refundId)).toEqual(WAITING);
    });

    it('is not opened again by an answer that comes after the callback', async () => {
      const order = await requested();
      monobank.duringRefund = () => callback(order);

      await service.process(order.refundId);

      expect((await refundsOf(order.orderId))[0]?.status).toBe('succeeded');
      expect(await eventsOf(order.refundId)).toEqual(['refund.requested', 'refund.succeeded']);
    });

    it('made in the cabinet: recorded, but not as money the customer has (#567)', async () => {
      const order = await waitingForRefund();

      await callback(order, true);

      const [manual] = await refundsOf(order.orderId);
      expect(manual).toMatchObject({
        reason: 'manual',
        status: 'processing',
        failureReason: 'from_future_income',
      });
      expect(await eventsOf(manual?.id ?? '')).toEqual(['refund.waiting_for_income']);
      expect(await service.requestForOrder(order.orderId)).toBe(false);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');

      await callback(order);
      expect(await eventsOf(manual?.id ?? '')).toEqual([
        'refund.waiting_for_income',
        'refund.succeeded',
      ]);
      // The hourly catch-up completes the order, as for any refund made outside the shop.
      await service.requestMissing();
      expect(await orderStatus(order.orderId)).toBe('refunded');
      expect(await refundsOf(order.orderId)).toHaveLength(1);
    });

    it('after a refusal: the refused refund waits again, and the order with it (#567)', async () => {
      const order = await requested();
      monobank.answer = 'refused';
      expect(await service.process(order.refundId)).toBe('failed');

      await callback(order, true);

      expect(await refundsOf(order.orderId)).toMatchObject([
        { id: order.refundId, status: 'processing', failureReason: 'from_future_income' },
      ]);
      expect(await orderStatus(order.orderId)).toBe('refund_pending');

      await callback(order);
      expect(await orderStatus(order.orderId)).toBe('refunded');
    });

    it('can be confirmed by staff once 14 days passed without LiqPay, who are told once', async () => {
      const order = await requested();
      await service.process(order.refundId);
      const confirm = () =>
        database.db.transaction((tx) =>
          service.recordBankTransfer(
            order.orderId,
            { refundId: order.refundId, actorId: randomUUID(), reference: null },
            tx,
          ),
        );
      const days = (count: number) => sql`now() - make_interval(hours => ${count * 24})`;
      const startedDaysAgo = (count: number) =>
        database.db
          .update(refunds)
          .set({ createdAt: days(count), lastCheckedAt: days(1.5) })
          .where(eq(refunds.id, order.refundId));

      await startedDaysAgo(13);
      await service.reconcile();
      expect((await confirm()).outcome).toBe('nothing_to_record');
      expect(await eventsOf(order.refundId)).toEqual(WAITING);

      await startedDaysAgo(15);
      await service.reconcile();
      await service.reconcile(new Date(Date.now() + 25 * 60 * 60 * 1000));
      expect(await eventsOf(order.refundId)).toEqual([...WAITING, 'refund.waiting_for_income']);

      expect((await confirm()).outcome).toBe('recorded');
      expect((await confirm()).outcome).toBe('already_recorded');
      await callback(order);
      expect(await orderStatus(order.orderId)).toBe('refunded');
      const events = await eventsOf(order.refundId);
      expect(events.filter((type) => type === 'refund.succeeded')).toHaveLength(1);
      expect(await refundsOf(order.orderId)).toHaveLength(1);
    });
  });

  describe('the time one run may take (#472 T10)', () => {
    const at = (interval: string) => sql`now() - ${interval}::interval`;

    it('reconciliation stops when it is over, and the next run goes on with the others', async () => {
      const refs: string[] = [];
      for (const wait of ['400 days', '399 days']) {
        const order = await waitingForRefund();
        monobank.answer = { status: 'processing', modifiedAt: null, failureReason: null };
        await service.requestForOrder(order.orderId);
        const [refund] = await refundsOf(order.orderId);
        await service.process(refund?.id ?? '');
        await database.db
          .update(refunds)
          .set({ lastCheckedAt: at(wait) })
          .where(eq(refunds.id, refund?.id ?? ''));
        refs.push(order.providerRef);
      }
      monobank.status = 'down';
      monobank.statusCalls = [];

      await service.reconcile(new Date(), 0);
      expect(monobank.statusCalls).toEqual(refs.slice(0, 1));
      await service.reconcile(new Date(), 0);
      expect(monobank.statusCalls).toEqual(refs);
    });

    it('the catch-up stops too, and a refund without an answer waits its turn', async () => {
      const refs: string[] = [];
      for (const [created, tried] of [
        ['401 days', '400 days'],
        ['2 hours', '399 days'],
      ] as const) {
        const order = await waitingForRefund();
        await service.requestForOrder(order.orderId);
        await database.db
          .update(refunds)
          .set({ createdAt: at(created), updatedAt: at(tried) })
          .where(eq(refunds.orderId, order.orderId));
        refs.push(order.providerRef);
      }
      monobank.status = 'down';

      await service.requestMissing(new Date(), 0);
      expect(monobank.statusCalls).toEqual(refs.slice(0, 1));
      await service.requestMissing(new Date(), 0);
      expect(monobank.statusCalls).toEqual(refs);
    });
  });

  describe('reconciliation of processing refunds', () => {
    async function processing() {
      const order = await waitingForRefund();
      monobank.answer = { status: 'processing', modifiedAt: null, failureReason: null };
      await service.requestForOrder(order.orderId);
      const [refund] = await refundsOf(order.orderId);
      await service.process(refund?.id ?? '');
      return { ...order, refundId: refund?.id ?? '' };
    }

    it('settles one the provider now reports reversed', async () => {
      const order = await processing();
      await database.db
        .update(refunds)
        .set({ lastCheckedAt: sql`now() - interval '6 minutes'` })
        .where(eq(refunds.id, order.refundId));
      monobank.status = 'reversed';

      expect(await service.reconcile()).toBeGreaterThanOrEqual(1);

      expect(await orderStatus(order.orderId)).toBe('refunded');
    });

    it('asks every 5 minutes in the first hour, then hourly', async () => {
      const young = await processing();
      const old = await processing();
      await database.db
        .update(refunds)
        .set({
          createdAt: sql`now() - interval '3 hours'`,
          lastCheckedAt: sql`now() - interval '10 minutes'`,
        })
        .where(eq(refunds.id, old.refundId));
      await database.db
        .update(refunds)
        .set({ lastCheckedAt: sql`now() - interval '1 minute'` })
        .where(eq(refunds.id, young.refundId));
      monobank.status = 'reversed';

      await service.reconcile();

      // Neither is due: the young one was asked a minute ago, the old one 10 minutes ago.
      expect((await refundsOf(young.orderId))[0]?.status).toBe('processing');
      expect((await refundsOf(old.orderId))[0]?.status).toBe('processing');

      await database.db
        .update(refunds)
        .set({ lastCheckedAt: sql`now() - interval '61 minutes'` })
        .where(eq(refunds.id, old.refundId));
      await service.reconcile();
      expect((await refundsOf(old.orderId))[0]?.status).toBe('succeeded');
      expect((await refundsOf(young.orderId))[0]?.status).toBe('processing');
    });

    it('keeps asking, and notes the time, while still processing', async () => {
      const order = await processing();
      await database.db
        .update(refunds)
        .set({ lastCheckedAt: null })
        .where(eq(refunds.id, order.refundId));

      expect(await service.reconcile()).toBe(0);

      const [refund] = await refundsOf(order.orderId);
      expect(refund?.status).toBe('processing');
      expect(refund?.lastCheckedAt).not.toBeNull();
      expect(monobank.refundCalls).toHaveLength(1);
    });
  });
});
