import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { orderSchema } from '@shop/contracts';
import type { OrderPaymentState, PaymentMethod, RefundStatus } from '@shop/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import type { OrderEvent } from '../../src/orders/order-state-machine.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { newSecretToken } from '../../src/platform/secret-token.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const TOTAL = 45_000;

describe('the payment state on the customer order view (#295)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;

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
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  /** A guest order and the token that opens its page. */
  async function guestOrder(method: PaymentMethod) {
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
    const token = newSecretToken();
    const order = await database.db.transaction(async (tx) => {
      const placed = await app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: method,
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
          paymentDueAt: method === 'card' ? new Date(Date.now() + 1_800_000) : null,
          checkoutKey: `guest:${randomUUID()}`,
          checkoutFingerprint: randomUUID(),
          accessToken: { token, sealed: 'not-used-here' },
        },
        tx,
      );
      if (method === 'cod') await app.get(PaymentsService).createCodPayment(placed.id, TOTAL, tx);
      return placed;
    });
    return { id: order.id, token };
  }

  async function attempt(
    orderId: string,
    status: 'created' | 'processing' | 'failed' | 'expired',
    failureReason: string | null = null,
  ) {
    await database.db.insert(payments).values({
      orderId,
      method: 'card',
      provider: 'monobank',
      providerRef: `inv-${randomUUID()}`,
      status,
      amount: TOTAL,
      currency: 'UAH',
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 1_200_000),
      failureReason,
    });
  }

  /** Money taken although the order was cancelled (ADR 0019), and its refunds, oldest first. */
  async function takenTooLate(orderId: string, ...refundStatuses: RefundStatus[]) {
    const [payment] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status: 'succeeded',
        excessReason: 'order_not_payable',
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 1_200_000),
      })
      .returning();
    for (const status of refundStatuses) {
      await database.db.insert(refunds).values({
        paymentId: payment?.id ?? '',
        orderId,
        reason: 'excess',
        method: 'provider',
        status,
        amount: TOTAL,
        currency: 'UAH',
      });
    }
  }

  async function apply(orderId: string, event: OrderEvent) {
    await database.db.transaction(async (tx) => {
      const result = await app.get(OrdersService).applyEvent(orderId, event, null, tx);
      if (!result.ok) throw new Error(`setup: ${event.type} refused`);
    });
  }

  async function stateOf(order: { id: string; token: string }): Promise<OrderPaymentState> {
    const response = await app.inject({
      method: 'GET',
      url: `/store/orders/${order.id}`,
      headers: { 'x-order-token': order.token },
    });
    expect(response.statusCode).toBe(200);
    return orderSchema.parse(response.json()).payment.state;
  }

  it('is not started before any attempt, and for an open page', async () => {
    const order = await guestOrder('card');
    expect(await stateOf(order)).toBe('not_started');
    await attempt(order.id, 'created');
    expect(await stateOf(order)).toBe('not_started');
  });

  it('is in progress while the bank checks the card (3-D Secure)', async () => {
    const order = await guestOrder('card');
    await attempt(order.id, 'processing');
    expect(await stateOf(order)).toBe('in_progress');
  });

  it('is declined after a refused card, and not started again after a newer page', async () => {
    const order = await guestOrder('card');
    await attempt(order.id, 'failed', '59');
    expect(await stateOf(order)).toBe('declined');
    await attempt(order.id, 'created');
    expect(await stateOf(order)).toBe('not_started');
  });

  it.each([['replaced'], ['provider_unavailable'], ['no_invoice']])(
    'is not declined for an attempt that failed as %s, which is not the card',
    async (reason) => {
      const order = await guestOrder('card');
      await attempt(order.id, 'failed', reason);
      expect(await stateOf(order)).toBe('not_started');
    },
  );

  it('is paid once the order was paid, also later in its life', async () => {
    const order = await guestOrder('card');
    await apply(order.id, {
      type: 'payment_succeeded',
      actor: 'system',
      amount: TOTAL,
      currency: 'UAH',
    });
    expect(await stateOf(order)).toBe('paid');
    await apply(order.id, { type: 'fulfilment_started', actor: 'staff' });
    expect(await stateOf(order)).toBe('paid');
  });

  it('is cash on delivery until the parcel is collected, then paid', async () => {
    const order = await guestOrder('cod');
    expect(await stateOf(order)).toBe('cash_on_delivery');
    await apply(order.id, { type: 'fulfilment_started', actor: 'staff' });
    await apply(order.id, { type: 'parcel_accepted', actor: 'system' });
    expect(await stateOf(order)).toBe('cash_on_delivery');
    await apply(order.id, { type: 'parcel_delivered', actor: 'system' });
    expect(await stateOf(order)).toBe('paid');
  });

  describe('of a cancelled order (#430 P8)', () => {
    async function cancelled(method: PaymentMethod) {
      const order = await guestOrder(method);
      await apply(order.id, { type: 'cancel_requested', actor: 'customer' });
      return order;
    }

    it.each([
      ['no refund yet', [], 'refund_pending'],
      ['a refund at the bank', ['processing'], 'refund_pending'],
      ['a refused refund, asked for again later', ['failed'], 'refund_pending'],
      ['a refund that worked on the second try', ['failed', 'succeeded'], 'refunded'],
    ] as const)('says where the money is: %s', async (_case, statuses, state) => {
      const order = await cancelled('card');
      await takenTooLate(order.id, ...statuses);
      expect(await stateOf(order)).toBe(state);
    });

    it('is refunded only when every payment went back', async () => {
      const order = await cancelled('card');
      await takenTooLate(order.id, 'succeeded');
      await takenTooLate(order.id, 'processing');
      expect(await stateOf(order)).toBe('refund_pending');
    });

    it('counts a card payment taken after the order became cash on delivery', async () => {
      const order = await cancelled('cod');
      expect(await stateOf(order)).toBe('cash_on_delivery');
      await takenTooLate(order.id);
      expect(await stateOf(order)).toBe('refund_pending');
    });

    it('is not started when no money was taken, whatever the attempts were', async () => {
      const order = await cancelled('card');
      await attempt(order.id, 'failed', '59');
      expect(await stateOf(order)).toBe('not_started');
    });
  });
});
