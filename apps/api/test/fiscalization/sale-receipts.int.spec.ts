import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { CheckboxProvider } from '../../src/fiscalization/checkbox/checkbox.provider.js';
import { withShiftLock } from '../../src/fiscalization/checkbox/shift-lock.js';
import { RedisTokenStore } from '../../src/fiscalization/checkbox/token-store.js';
import { FiscalProviderError } from '../../src/fiscalization/fiscal-provider.js';
import {
  FiscalReceiptsService,
  WrongRegisterError,
} from '../../src/fiscalization/fiscal-receipts.service.js';
import type { FiscalSettings } from '../../src/fiscalization/fiscal-receipts.service.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { CloseShiftJob } from '../../src/fiscalization/close-shift.job.js';
import { ExcessSaleReceiptJob } from '../../src/fiscalization/excess-sale-receipt.job.js';
import { ReturnReceiptJob } from '../../src/fiscalization/return-receipt.job.js';
import { SaleReceiptJob } from '../../src/fiscalization/sale-receipt.job.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { createRedisClient } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { UNUSED_STORAGE } from '../support/config.js';
import {
  FAKE_CASHIER_PIN,
  FAKE_CHECKBOX_URL,
  FAKE_LICENSE_KEY,
  FakeCheckbox,
} from '../support/fake-checkbox.js';
import { composeImage } from '../support/images.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** Two lines: 2 × 450 UAH and 1 × 100 UAH, minus a 50 UAH discount. */
const TOTAL = 95_000;

describe('sale receipts (real Postgres and Redis, fake Checkbox)', () => {
  let database: MigratedDatabase;
  let redisContainer: StartedRedisContainer;
  let redis: RedisClient;
  let app: NestFastifyApplication;
  let checkbox: FakeCheckbox;
  let server: SetupServer;

  beforeAll(async () => {
    [database, redisContainer] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    redis = createRedisClient(redisContainer.getConnectionUrl());
    await redis.connect();
    checkbox = new FakeCheckbox();
    server = setupServer(...checkbox.handlers());
    server.listen({ onUnhandledFrame: 'error' });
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

  beforeEach(async () => {
    checkbox = new FakeCheckbox();
    server.resetHandlers(...checkbox.handlers());
    await redis.del('checkbox:token');
  });

  afterEach(() => {
    server.resetHandlers();
  });

  afterAll(async () => {
    server.close();
    await app.close();
    redis.destroy();
    await Promise.all([database.stop(), redisContainer.stop()]);
  });

  function service(settings: Partial<FiscalSettings> = {}, configured = true) {
    return new FiscalReceiptsService(
      database.db,
      app.get(OrdersService),
      app.get(PaymentsService),
      app.get(RefundsService),
      redis,
      configured
        ? new CheckboxProvider({
            baseUrl: FAKE_CHECKBOX_URL,
            licenseKey: FAKE_LICENSE_KEY,
            cashierPin: FAKE_CASHIER_PIN,
            tokens: new RedisTokenStore(redis),
            pollDelaysMs: [5, 5, 5],
          })
        : undefined,
      { taxCodes: [], requireTestRegister: true, codReceipts: false, ...settings },
      app.get(OutboxService),
    );
  }

  /** A paid order and its payment; card succeeded unless told otherwise. */
  async function paid(
    options: {
      method?: 'card' | 'cod';
      excess?: 'duplicate' | 'order_not_payable';
      status?: 'succeeded' | 'created';
      amount?: number;
    } = {},
  ): Promise<{ orderId: string; paymentId: string; skus: string[] }> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const variants = await database.db
      .insert(productVariants)
      .values([
        { productId: product?.id ?? '', sku: `SNK-${randomUUID()}`, priceAmount: 45_000 },
        { productId: product?.id ?? '', sku: `LACE-${randomUUID()}`, priceAmount: 10_000 },
      ])
      .returning();
    const [shoes, laces] = variants;
    const method = options.method ?? 'card';
    return database.db.transaction(async (tx) => {
      const order = await app.get(OrdersService).placeOrder(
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
              variantId: shoes?.id ?? '',
              productName: { uk: 'Кеди білі', en: 'White sneakers' },
              sku: shoes?.sku ?? '',
              attributes: {},
              unitPriceAmount: 45_000,
              quantity: 2,
            },
            {
              variantId: laces?.id ?? '',
              productName: { uk: 'Шнурки' },
              sku: laces?.sku ?? '',
              attributes: {},
              unitPriceAmount: 10_000,
              quantity: 1,
            },
          ],
          discountAmount: 5_000,
          shippingAmount: 0,
          paymentDueAt: method === 'card' ? new Date(Date.now() + 1_800_000) : null,
        },
        tx,
      );
      if (method === 'cod') {
        // Collected on delivery: its receipt comes from the waybill flow, not from here (#303).
        await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
        await app.get(PaymentsService).markCodCollected(order.id, tx);
        const [cod] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.orderId, order.id));
        return {
          orderId: order.id,
          paymentId: cod?.id ?? '',
          skus: [shoes?.sku ?? '', laces?.sku ?? ''],
        };
      }
      const [payment] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          method: 'card',
          provider: 'monobank',
          providerRef: `inv-${randomUUID()}`,
          status: options.status ?? 'succeeded',
          amount: options.amount ?? TOTAL,
          currency: 'UAH',
          idempotencyKey: randomUUID(),
          expiresAt: new Date(Date.now() + 1_200_000),
          ...(options.excess !== undefined && { excessReason: options.excess }),
        })
        .returning();
      return {
        orderId: order.id,
        paymentId: payment?.id ?? '',
        skus: [shoes?.sku ?? '', laces?.sku ?? ''],
      };
    });
  }

  async function receiptOf(paymentId: string) {
    const [row] = await database.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, paymentId));
    return row;
  }

  it('issues the sale receipt: lines, discount and card payment as Checkbox wants them', async () => {
    const order = await paid();

    expect(await service().issueSale(order.paymentId)).toBe('issued');

    const row = await receiptOf(order.paymentId);
    expect(row).toMatchObject({
      orderId: order.orderId,
      kind: 'sale',
      status: 'issued',
      amount: TOTAL,
      fiscalCode: expect.stringMatching(/^FC-/) as unknown,
      taxUrl: expect.stringContaining('cabinet.tax.gov.ua') as unknown,
    });
    expect(row?.issuedAt).toEqual(new Date('2026-12-16T08:00:00Z'));
    expect(checkbox.receipts.get(row?.id ?? '')?.payload).toEqual({
      id: row?.id,
      goods: [
        {
          good: { code: order.skus[0], name: 'Кеди білі', price: 45_000 },
          quantity: 2_000,
          is_return: false,
        },
        {
          good: { code: order.skus[1], name: 'Шнурки', price: 10_000 },
          quantity: 1_000,
          is_return: false,
        },
      ],
      discounts: [{ type: 'DISCOUNT', mode: 'VALUE', value: 5_000 }],
      payments: [{ type: 'CASHLESS', value: TOTAL, label: 'Інтернет еквайринг' }],
      delivery: { email: 'olena@example.com' },
    });
    expect(checkbox.shiftOpens).toBe(1);
  });

  it('signs in once and opens one shift for many receipts; the token lives in Redis', async () => {
    const first = await paid();
    const second = await paid();
    const receipts = service();

    await receipts.issueSale(first.paymentId);
    // Another worker: its own service, the same Redis.
    await service().issueSale(second.paymentId);

    expect(checkbox.signIns).toBe(1);
    expect(checkbox.shiftOpens).toBe(1);
    const token = await redis.get('checkbox:token');
    expect(token !== null && checkbox.tokens.has(token)).toBe(true);
    expect(await redis.ttl('checkbox:token')).toBeGreaterThan(6 * 24 * 60 * 60);
  });

  it('opens one shift when two workers start their first receipts together', async () => {
    const first = await paid();
    const second = await paid();

    const outcomes = await Promise.all([
      service().issueSale(first.paymentId),
      service().issueSale(second.paymentId),
    ]);

    expect(outcomes).toEqual(['issued', 'issued']);
    expect(checkbox.shiftOpens).toBe(1);
  });

  it('waits for a shift another worker opened, even without the lock', async () => {
    const first = await paid();
    const second = await paid();
    // Redis down: no lock, so both ask Checkbox to open a shift.
    const offline = createRedisClient('redis://127.0.0.1:1');
    const lockless = (settings: Partial<FiscalSettings> = {}) =>
      new FiscalReceiptsService(
        database.db,
        app.get(OrdersService),
        app.get(PaymentsService),
        app.get(RefundsService),
        offline,
        new CheckboxProvider({
          baseUrl: FAKE_CHECKBOX_URL,
          licenseKey: FAKE_LICENSE_KEY,
          cashierPin: FAKE_CASHIER_PIN,
          tokens: new RedisTokenStore(offline),
          pollDelaysMs: [5, 5, 5],
        }),
        { taxCodes: [], requireTestRegister: true, codReceipts: false, ...settings },
        app.get(OutboxService),
      );

    const outcomes = await Promise.all([
      lockless().issueSale(first.paymentId),
      lockless().issueSale(second.paymentId),
    ]);

    expect(outcomes).toEqual(['issued', 'issued']);
    expect(checkbox.shiftOpens).toBe(1);
  });

  it('waits for the shift when its own open is refused because another worker opened one', async () => {
    const order = await paid();
    checkbox.openedElsewhere = true;

    expect(await service().issueSale(order.paymentId)).toBe('issued');

    expect(checkbox.shiftOpens).toBe(1);
  });

  it('lets one holder of the shift lock work at a time', async () => {
    const running: string[] = [];
    const overlaps: number[] = [];
    const hold = (name: string) =>
      withShiftLock(
        redis,
        async () => {
          running.push(name);
          overlaps.push(running.length);
          await new Promise((resolve) => setTimeout(resolve, 50));
          running.splice(running.indexOf(name), 1);
        },
        { pollMs: 10 },
      );

    await Promise.all([hold('a'), hold('b'), hold('c')]);

    expect(overlaps).toEqual([1, 1, 1]);
    expect(await redis.get('lock:checkbox-shift')).toBeNull();
  });

  it('keeps the shift lock while the work outlasts its TTL, and frees only its own', async () => {
    const ttlMs = 300;
    let second = false;
    const outlasting = withShiftLock(
      redis,
      async () => {
        // Three TTLs of work: without renewal the lock would expire and let the other in.
        await new Promise((resolve) => setTimeout(resolve, ttlMs * 3));
        expect(second).toBe(false);
      },
      { ttlMs, pollMs: 20 },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const waiting = withShiftLock(
      redis,
      () => {
        second = true;
        return Promise.resolve();
      },
      { ttlMs, pollMs: 20 },
    );
    await Promise.all([outlasting, waiting]);
    expect(second).toBe(true);
    expect(await redis.get('lock:checkbox-shift')).toBeNull();

    // A holder whose lock expired and was taken by another worker leaves the new one alone.
    await withShiftLock(redis, async () => {
      await redis.set('lock:checkbox-shift', 'another-worker', { PX: 10_000 });
    });
    expect(await redis.get('lock:checkbox-shift')).toBe('another-worker');
    await redis.del('lock:checkbox-shift');
  });

  it('signs in again when Checkbox no longer accepts the cached token', async () => {
    const first = await paid();
    const second = await paid();
    await service().issueSale(first.paymentId);
    const old = await redis.get('checkbox:token');
    checkbox.revokeTokens();

    expect(await service().issueSale(second.paymentId)).toBe('issued');

    expect(checkbox.signIns).toBe(2);
    expect(await redis.get('checkbox:token')).not.toBe(old);
  });

  it('sends the tax codes on every line and on the discount when the register has them', async () => {
    const order = await paid();

    await service({ taxCodes: [8] }).issueSale(order.paymentId);

    const payload = checkbox.receipts.get((await receiptOf(order.paymentId))?.id ?? '')?.payload;
    expect(payload).toMatchObject({
      goods: [{ good: { tax: [8] } }, { good: { tax: [8] } }],
      discounts: [{ tax_codes: [8] }],
    });
  });

  it('never issues twice: a repeat after success does nothing; a lost answer is read back', async () => {
    const issued = await paid();
    await service().issueSale(issued.paymentId);
    const sellsAfterFirst = checkbox.sells;
    expect(await service().issueSale(issued.paymentId)).toBe('already_issued');
    expect(checkbox.sells).toBe(sellsAfterFirst);

    // Created at Checkbox, but our row never heard back.
    const lost = await paid();
    await database.db
      .insert(fiscalReceipts)
      .values({ orderId: lost.orderId, kind: 'sale', paymentId: lost.paymentId, amount: TOTAL });
    const row = await receiptOf(lost.paymentId);
    checkbox.preload(row?.id ?? '');

    expect(await service().issueSale(lost.paymentId)).toBe('issued');
    expect(checkbox.receipts.size).toBe(2);
  });

  it('waits on a receipt still being created; the retry then finishes it without a second one', async () => {
    const order = await paid();
    checkbox.plan = 'stuck';

    await expect(service().issueSale(order.paymentId)).rejects.toMatchObject({ retryable: true });
    expect((await receiptOf(order.paymentId))?.status).toBe('pending');

    checkbox.finishStuck();
    expect(await service().issueSale(order.paymentId)).toBe('issued');
    expect(checkbox.receipts.size).toBe(1);
  });

  it('reads past a "being created" 429', async () => {
    const order = await paid();
    checkbox.plan = 'busy-once';

    expect(await service().issueSale(order.paymentId)).toBe('issued');
  });

  it('marks the receipt failed when Checkbox reports an error, and leaves it for staff', async () => {
    const order = await paid();
    checkbox.plan = 'error';

    expect(await service().issueSale(order.paymentId)).toBe('failed');

    expect(await receiptOf(order.paymentId)).toMatchObject({
      status: 'failed',
      failureReason: 'ERROR',
    });
    // Staff are alerted through the outbox (#265).
    const receiptId = (await receiptOf(order.paymentId))?.id ?? '';
    const [event] = await database.db
      .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, receiptId));
    expect(event).toEqual({
      type: 'fiscal_receipt.failed',
      payload: { receiptId, orderId: order.orderId, kind: 'sale', reason: 'ERROR' },
    });
    const sells = checkbox.sells;
    expect(await service().issueSale(order.paymentId)).toBe('failed');
    expect(checkbox.sells).toBe(sells);
  });

  it('fails a refusal for good (e.g. the test register limit), retries an outage', async () => {
    const refused = await paid();
    checkbox.sellFailure = { status: 403, code: 'cash_register.receipts_limit' };
    expect(await service().issueSale(refused.paymentId)).toBe('failed');
    expect(await receiptOf(refused.paymentId)).toMatchObject({
      status: 'failed',
      failureReason: 'cash_register.receipts_limit',
    });

    const outage = await paid();
    checkbox.sellFailure = { status: 503 };
    const error: unknown = await service()
      .issueSale(outage.paymentId)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FiscalProviderError);
    expect((error as FiscalProviderError).retryable).toBe(true);
    expect((await receiptOf(outage.paymentId))?.status).toBe('pending');
  });

  it('sends nothing when the receipt would not add up to the payment', async () => {
    const order = await paid({ amount: TOTAL + 1 });

    expect(await service().issueSale(order.paymentId)).toBe('failed');

    expect(await receiptOf(order.paymentId)).toMatchObject({
      status: 'failed',
      failureReason: 'total_mismatch',
    });
    expect(checkbox.sells).toBe(0);
  });

  it.each([
    ['a COD payment', { method: 'cod' as const }],
    ['a payment not succeeded', { status: 'created' as const }],
  ])('skips %s: no receipt row, no call', async (_case, options) => {
    const order = await paid(options);

    expect(await service().issueSale(order.paymentId)).toBe('skipped');

    expect(await receiptOf(order.paymentId)).toBeUndefined();
    expect(checkbox.signIns).toBe(0);
  });

  it.each(['duplicate', 'order_not_payable'] as const)(
    'issues a sale receipt for an excess payment (%s): the order lines, for the amount paid (#301)',
    async (excess) => {
      const order = await paid({ excess });

      expect(await service().issueSale(order.paymentId)).toBe('issued');

      expect(await receiptOf(order.paymentId)).toMatchObject({
        kind: 'sale',
        status: 'issued',
        amount: TOTAL,
      });
      expect(checkbox.sells).toBe(1);
    },
  );

  it('issues excess sale receipts from payment.excess, with the sale receipt job retries', () => {
    const job = new ExcessSaleReceiptJob(service());
    expect(job).toMatchObject({ queue: 'fiscalization', attempts: 12 });
    expect(job.consumes.type).toBe('payment.excess');
  });

  it('refuses a real register outside production before any receipt', async () => {
    const order = await paid();
    checkbox.isTest = false;

    await expect(service().issueSale(order.paymentId)).rejects.toBeInstanceOf(WrongRegisterError);

    expect(checkbox.sells).toBe(0);
    // And a test register where a real one is required.
    checkbox.isTest = true;
    await expect(
      service({ requireTestRegister: false }).issueSale(order.paymentId),
    ).rejects.toBeInstanceOf(WrongRegisterError);
    expect(checkbox.sells).toBe(0);
  });

  it('does nothing without a configured register', async () => {
    const order = await paid();
    expect(await service({}, false).issueSale(order.paymentId)).toBe('not_configured');
    expect(await receiptOf(order.paymentId)).toBeUndefined();
  });

  it('runs in the fiscalization queue on payment.succeeded, with 12 attempts', () => {
    const job = new SaleReceiptJob(service());
    expect(job).toMatchObject({
      queue: 'fiscalization',
      name: 'fiscalization.issue_sale_receipt',
      attempts: 12,
    });
    expect(job.consumes.type).toBe('payment.succeeded');
  });

  /** A succeeded full refund of the payment, as RefundsService records it. */
  async function refunded(order: { orderId: string; paymentId: string }, amount = TOTAL) {
    const [refund] = await database.db
      .insert(refunds)
      .values({
        paymentId: order.paymentId,
        orderId: order.orderId,
        reason: 'order',
        method: 'provider',
        status: 'succeeded',
        amount,
        currency: 'UAH',
        providerModifiedAt: new Date(),
      })
      .returning();
    return refund?.id ?? '';
  }

  async function returnOf(refundId: string) {
    const [row] = await database.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.refundId, refundId));
    return row;
  }

  describe('return receipts (#261)', () => {
    it('returns every line of the sale, linked to its receipt, for the refunded amount', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const sale = await receiptOf(order.paymentId);
      const refundId = await refunded(order);

      expect(await service().issueReturn(refundId)).toBe('issued');

      const row = await returnOf(refundId);
      expect(row).toMatchObject({
        kind: 'return',
        status: 'issued',
        amount: TOTAL,
        relatedReceiptId: sale?.id,
        paymentId: null,
        fiscalCode: expect.stringMatching(/^FC-/) as unknown,
      });
      expect(checkbox.receipts.get(row?.id ?? '')?.payload).toEqual({
        id: row?.id,
        goods: [
          {
            good: { code: order.skus[0], name: 'Кеди білі', price: 45_000 },
            quantity: 2_000,
            is_return: true,
          },
          {
            good: { code: order.skus[1], name: 'Шнурки', price: 10_000 },
            quantity: 1_000,
            is_return: true,
          },
        ],
        discounts: [{ type: 'DISCOUNT', mode: 'VALUE', value: 5_000 }],
        payments: [{ type: 'CASHLESS', value: TOTAL, label: 'Інтернет еквайринг' }],
        delivery: { email: 'olena@example.com' },
        related_receipt_id: sale?.id,
      });
      // A repeat sends nothing.
      const sells = checkbox.sells;
      expect(await service().issueReturn(refundId)).toBe('already_issued');
      expect(checkbox.sells).toBe(sells);
    });

    it('waits while the sale receipt is not issued yet, then issues the return', async () => {
      const order = await paid();
      const refundId = await refunded(order);

      // The sale job has not run yet.
      await expect(service().issueReturn(refundId)).rejects.toMatchObject({ retryable: true });
      // The sale receipt is still being created.
      checkbox.plan = 'stuck';
      await expect(service().issueSale(order.paymentId)).rejects.toMatchObject({ retryable: true });
      await expect(service().issueReturn(refundId)).rejects.toMatchObject({ retryable: true });
      expect(await returnOf(refundId)).toBeUndefined();

      checkbox.finishStuck();
      checkbox.plan = 'done';
      await service().issueSale(order.paymentId);
      expect(await service().issueReturn(refundId)).toBe('issued');
    });

    it('fails the return, sending nothing, when the sale receipt failed', async () => {
      const order = await paid();
      checkbox.plan = 'error';
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      const sells = checkbox.sells;

      expect(await service().issueReturn(refundId)).toBe('failed');

      expect(await returnOf(refundId)).toMatchObject({
        status: 'failed',
        failureReason: 'sale_receipt_failed',
      });
      expect(checkbox.sells).toBe(sells);
    });

    it('returns an excess payment against its own sale receipt, waiting for it first (#301)', async () => {
      const order = await paid({ excess: 'duplicate' });
      const refundId = await refunded(order);

      // Its sale receipt job has not run yet: the return waits (the job retries).
      await expect(service().issueReturn(refundId)).rejects.toBeInstanceOf(FiscalProviderError);
      expect(await returnOf(refundId)).toBeUndefined();

      await service().issueSale(order.paymentId);
      const sale = await receiptOf(order.paymentId);
      expect(await service().issueReturn(refundId)).toBe('issued');

      expect(await returnOf(refundId)).toMatchObject({
        kind: 'return',
        status: 'issued',
        relatedReceiptId: sale?.id,
      });
    });

    it('issues no return for a COD payment, which had no sale receipt here', async () => {
      const order = await paid({ method: 'cod' });
      const refundId = await refunded(order);

      expect(await service().issueReturn(refundId)).toBe('skipped');

      expect(await returnOf(refundId)).toBeUndefined();
      expect(checkbox.sells).toBe(0);
    });

    it('sends nothing when the return would not add up to the refund', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const sells = checkbox.sells;
      const refundId = await refunded(order, TOTAL - 1);

      expect(await service().issueReturn(refundId)).toBe('failed');

      expect(await returnOf(refundId)).toMatchObject({ failureReason: 'total_mismatch' });
      expect(checkbox.sells).toBe(sells);
    });

    it('never issues the return twice: a lost answer is read back (receipt.already_exists)', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const sale = await receiptOf(order.paymentId);
      const refundId = await refunded(order);
      // Created at Checkbox, but our row never heard back.
      await database.db.insert(fiscalReceipts).values({
        orderId: order.orderId,
        kind: 'return',
        refundId,
        amount: TOTAL,
        relatedReceiptId: sale?.id ?? '',
      });
      const row = await returnOf(refundId);
      checkbox.preload(row?.id ?? '');
      const sells = checkbox.sells;

      expect(await service().issueReturn(refundId)).toBe('issued');

      // The create was answered `receipt.already_exists`; nothing new at Checkbox.
      expect(checkbox.sells).toBe(sells + 1);
      expect(checkbox.receipts.size).toBe(2);
      expect(await returnOf(refundId)).toMatchObject({
        id: row?.id,
        status: 'issued',
        fiscalCode: expect.stringMatching(/^FC-/) as unknown,
      });
    });

    it('retries a Checkbox outage, then issues one return with the same ID', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      checkbox.sellFailure = { status: 503 };

      const error: unknown = await service()
        .issueReturn(refundId)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(FiscalProviderError);
      expect((error as FiscalProviderError).retryable).toBe(true);
      const pending = await returnOf(refundId);
      expect(pending?.status).toBe('pending');

      checkbox.sellFailure = undefined;
      expect(await service().issueReturn(refundId)).toBe('issued');
      expect(await returnOf(refundId)).toMatchObject({ id: pending?.id, status: 'issued' });
      // The sale and one return.
      expect(checkbox.receipts.size).toBe(2);
    });

    it('waits on a return still being created; the retry finishes it without a second one', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      checkbox.plan = 'stuck';

      await expect(service().issueReturn(refundId)).rejects.toMatchObject({ retryable: true });
      expect((await returnOf(refundId))?.status).toBe('pending');

      checkbox.finishStuck();
      expect(await service().issueReturn(refundId)).toBe('issued');
      expect(checkbox.receipts.size).toBe(2);
    });

    it('marks the return failed on a Checkbox error and alerts staff; a repeat sends nothing', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      checkbox.plan = 'error';

      expect(await service().issueReturn(refundId)).toBe('failed');

      const row = await returnOf(refundId);
      expect(row).toMatchObject({ status: 'failed', failureReason: 'ERROR' });
      const [event] = await database.db
        .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, row?.id ?? ''));
      expect(event).toEqual({
        type: 'fiscal_receipt.failed',
        payload: { receiptId: row?.id, orderId: order.orderId, kind: 'return', reason: 'ERROR' },
      });
      const sells = checkbox.sells;
      expect(await service().issueReturn(refundId)).toBe('failed');
      expect(checkbox.sells).toBe(sells);
    });

    it('fails a refused return for good (e.g. the test register limit)', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      checkbox.sellFailure = { status: 403, code: 'cash_register.receipts_limit' };

      expect(await service().issueReturn(refundId)).toBe('failed');

      expect(await returnOf(refundId)).toMatchObject({
        status: 'failed',
        failureReason: 'cash_register.receipts_limit',
      });
    });

    it('skips a refund that has not succeeded, and does nothing without a register', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      await database.db
        .update(refunds)
        .set({ status: 'processing' })
        .where(eq(refunds.id, refundId));
      const sells = checkbox.sells;

      expect(await service().issueReturn(refundId)).toBe('skipped');
      expect(await service({}, false).issueReturn(refundId)).toBe('not_configured');

      expect(await returnOf(refundId)).toBeUndefined();
      expect(checkbox.sells).toBe(sells);
    });

    it('issues the return from the refund.succeeded job', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      const job = new ReturnReceiptJob(service());

      await job.handle(
        job.schema.parse({
          eventId: randomUUID(),
          type: 'refund.succeeded',
          aggregateType: 'refund',
          aggregateId: refundId,
          occurredAt: new Date().toISOString(),
          payload: {
            refundId,
            orderId: order.orderId,
            paymentId: order.paymentId,
            reason: 'order',
          },
        }),
      );

      expect((await returnOf(refundId))?.status).toBe('issued');
    });

    it('runs in the fiscalization queue on refund.succeeded, with 12 attempts', () => {
      const job = new ReturnReceiptJob(service());
      expect(job).toMatchObject({ queue: 'fiscalization', attempts: 12 });
      expect(job.consumes.type).toBe('refund.succeeded');
    });
  });

  describe('the nightly shift close (#261)', () => {
    beforeEach(async () => {
      // Earlier tests leave receipts pending on purpose (outages): not this shift's.
      await database.db
        .update(fiscalReceipts)
        .set({ status: 'failed', failureReason: 'test' })
        .where(eq(fiscalReceipts.status, 'pending'));
    });

    it('closes the open shift and waits for it to close', async () => {
      checkbox.openShift();

      expect(await service().closeShift({ waitMs: 0 })).toBe('closed');

      expect(checkbox.closes).toBe(1);
      expect(checkbox.shiftStatus).toBe('CLOSED');
      // A new receipt then opens a new shift.
      const order = await paid();
      expect(await service().issueSale(order.paymentId)).toBe('issued');
      expect(checkbox.shiftOpens).toBe(1);
    });

    it('does nothing without an open shift', async () => {
      expect(await service().closeShift({ waitMs: 0 })).toBe('no_shift');
      expect(checkbox.closes).toBe(0);
    });

    it('does nothing when the shift is already closed (a retried close)', async () => {
      checkbox.openShift();
      await service().closeShift({ waitMs: 0 });

      expect(await service().closeShift({ waitMs: 0 })).toBe('no_shift');

      expect(checkbox.closes).toBe(1);
    });

    it('waits for a receipt still being issued before closing', async () => {
      checkbox.openShift();
      const order = await paid();
      await database.db.insert(fiscalReceipts).values({
        orderId: order.orderId,
        kind: 'sale',
        paymentId: order.paymentId,
        amount: TOTAL,
      });
      const row = await receiptOf(order.paymentId);
      // It finishes a moment later.
      setTimeout(() => {
        void database.db
          .update(fiscalReceipts)
          .set({ status: 'failed', failureReason: 'test' })
          .where(eq(fiscalReceipts.id, row?.id ?? ''))
          // Drizzle queries run only once awaited or `then`-ed.
          .then(() => undefined);
      }, 100);
      const started = Date.now();

      expect(await service().closeShift({ waitMs: 5_000, pollMs: 20 })).toBe('closed');

      expect(Date.now() - started).toBeGreaterThanOrEqual(90);
      expect(Date.now() - started).toBeLessThan(4_000);
    });

    it('closes after the wait even if a receipt is still pending, and retries a refusal', async () => {
      checkbox.openShift();
      const order = await paid();
      await database.db.insert(fiscalReceipts).values({
        orderId: order.orderId,
        kind: 'sale',
        paymentId: order.paymentId,
        amount: TOTAL,
      });
      checkbox.closeRefusals = 1;

      // Checkbox refuses while a transaction is unfinished: the job tries again.
      await expect(service().closeShift({ waitMs: 30, pollMs: 10 })).rejects.toMatchObject({
        retryable: true,
        code: 'cash_register.is_not_ready',
      });
      expect(await service().closeShift({ waitMs: 30, pollMs: 10 })).toBe('closed');
    });

    it('retries a Checkbox outage on close, leaving the shift open, then closes it', async () => {
      checkbox.openShift();
      server.use(
        http.post(`${FAKE_CHECKBOX_URL}/api/v1/shifts/close`, () => HttpResponse.error(), {
          once: true,
        }),
      );

      await expect(service().closeShift({ waitMs: 0 })).rejects.toMatchObject({
        retryable: true,
      });
      expect(checkbox.shiftStatus).toBe('OPENED');

      expect(await service().closeShift({ waitMs: 0 })).toBe('closed');
      expect(checkbox.closes).toBe(1);
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('retries a 5xx on close', async () => {
      checkbox.openShift();
      server.use(
        http.post(
          `${FAKE_CHECKBOX_URL}/api/v1/shifts/close`,
          () => HttpResponse.json({ message: 'down' }, { status: 502 }),
          { once: true },
        ),
      );

      await expect(service().closeShift({ waitMs: 0 })).rejects.toMatchObject({
        retryable: true,
      });
      expect(await service().closeShift({ waitMs: 0 })).toBe('closed');
    });

    it('signs in again when the cached token is revoked before the close', async () => {
      checkbox.openShift();
      // A token from an earlier sign-in, no longer accepted.
      await redis.set('checkbox:token', 'token-revoked', { EX: 60 });

      expect(await service().closeShift({ waitMs: 0 })).toBe('closed');

      expect(checkbox.signIns).toBe(1);
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('does nothing without a configured register', async () => {
      checkbox.openShift();
      expect(await service({}, false).closeShift({ waitMs: 0 })).toBe('not_configured');
      expect(checkbox.closes).toBe(0);
    });

    it('closes from the scheduled job', async () => {
      checkbox.openShift();
      await new CloseShiftJob(service()).handle();
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('runs at 23:45 Kyiv time with 6 attempts', () => {
      expect(new CloseShiftJob(service())).toMatchObject({
        queue: 'fiscalization',
        name: 'fiscalization.close_shift',
        schedule: { pattern: '45 23 * * *', tz: 'Europe/Kyiv' },
        attempts: 6,
      });
    });
  });
});
