import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq, sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { IssueMissingReceiptsJob } from '../../src/fiscalization/issue-missing-receipts.job.js';
import { MissingReceiptsService } from '../../src/fiscalization/missing-receipts.service.js';
import { ReportMissingReceiptsJob } from '../../src/fiscalization/report-missing-receipts.job.js';
import { ReturnReceiptJob } from '../../src/fiscalization/return-receipt.job.js';
import { SaleReceiptJob } from '../../src/fiscalization/sale-receipt.job.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { retryFailedJobs } from '../../src/platform/queue/retry-failed-jobs.js';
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
import { recordByHand } from '../support/hand-receipts.js';
import { composeImage } from '../support/images.js';
import { gate } from '../support/locks.js';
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

  function provider(client = redis) {
    return new CheckboxProvider({
      baseUrl: FAKE_CHECKBOX_URL,
      licenseKey: FAKE_LICENSE_KEY,
      cashierPin: FAKE_CASHIER_PIN,
      tokens: new RedisTokenStore(client),
      pollDelaysMs: [5, 5, 5],
    });
  }

  function service(
    settings: Partial<FiscalSettings> = {},
    configured = true,
    client: RedisClient = redis,
  ) {
    return new FiscalReceiptsService(
      database.db,
      app.get(OrdersService),
      app.get(PaymentsService),
      app.get(RefundsService),
      client,
      configured ? provider(client) : undefined,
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

  /** The staff alerts written about a receipt that failed for good. */
  async function alertsFor(receiptId: string | undefined) {
    return database.db
      .select({ type: outboxEvents.eventType })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, receiptId ?? ''));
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

    // Long enough for both to be told that there is no shift.
    checkbox.shiftAnswerMs = 200;

    const outcomes = await Promise.all([
      service().issueSale(first.paymentId),
      service().issueSale(second.paymentId),
    ]);

    expect(outcomes).toEqual(['issued', 'issued']);
    expect(checkbox.shiftOpens).toBe(1);
    // Only one asked: without the lock the other does too, and Checkbox refuses it (#472 T21).
    expect(checkbox.shiftOpenRequests).toBe(1);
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
    // Renewed every third of it: a busy machine must stall for over 600 ms to break this.
    const ttlMs = 1_000;
    let second = false;
    const started = gate();
    const outlasting = withShiftLock(
      redis,
      async () => {
        started.open();
        // Over two TTLs of work: without renewal the lock would expire and let the other in.
        await new Promise((resolve) => setTimeout(resolve, ttlMs * 2.2));
        expect(second).toBe(false);
      },
      { ttlMs, pollMs: 20 },
    );
    await started.opened;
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
      await redis.set('lock:checkbox-shift', 'another-worker', {
        expiration: { type: 'PX', value: 10_000 },
      });
    });
    expect(await redis.get('lock:checkbox-shift')).toBe('another-worker');
    await redis.del('lock:checkbox-shift');
  });

  it('issues receipts while Redis takes commands but never answers (#427 O6)', async () => {
    // Connected and silent, like a Redis in the middle of a failover.
    const never = () => new Promise<never>(() => undefined);
    const silent = { get: never, set: never, del: never, eval: never } as unknown as RedisClient;
    const order = await paid();

    expect(await service({}, true, silent).issueSale(order.paymentId)).toBe('issued');

    expect(checkbox.sells).toBe(1);
    // Forgetting a token Checkbox refused does not wait for Redis either.
    await new RedisTokenStore(silent).clear();
  }, 10_000);

  it('frees a shift lock that Redis granted after the deadline (#427 O6)', async () => {
    const set = redis.set.bind(redis);
    const late = vi.spyOn(redis, 'set').mockImplementationOnce(async (...args) => {
      await set(...args);
      return new Promise<never>(() => undefined);
    });
    let heldWhileWorking: string | null = null;

    await withShiftLock(redis, async () => {
      heldWhileWorking = await redis.get('lock:checkbox-shift');
    });
    late.mockRestore();

    expect(heldWhileWorking).not.toBeNull();
    expect(await redis.get('lock:checkbox-shift')).toBeNull();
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
      payload: {
        receiptId,
        orderId: order.orderId,
        kind: 'sale',
        paymentId: order.paymentId,
        reason: 'ERROR',
      },
    });
    const sells = checkbox.sells;
    expect(await service().issueSale(order.paymentId)).toBe('failed');
    expect(checkbox.sells).toBe(sells);
  });

  it('fails a refusal of the receipt itself for good, retries an outage', async () => {
    const refused = await paid();
    checkbox.sellFailure = { status: 400, code: 'receipt.payment_sum_too_small' };
    expect(await service().issueSale(refused.paymentId)).toBe('failed');
    expect(await receiptOf(refused.paymentId)).toMatchObject({
      status: 'failed',
      failureReason: 'receipt.payment_sum_too_small',
    });
    const invalid = await paid();
    checkbox.sellFailure = { status: 422 };
    expect(await service().issueSale(invalid.paymentId)).toBe('failed');

    const outage = await paid();
    checkbox.sellFailure = { status: 503 };
    const error: unknown = await service()
      .issueSale(outage.paymentId)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FiscalProviderError);
    expect((error as FiscalProviderError).retryable).toBe(true);
    expect((await receiptOf(outage.paymentId))?.status).toBe('pending');
  });

  it.each([
    [409, 'online.need_to_go_offline'],
    [400, 'cash_register.is_not_ready'],
    [401, 'cash_register.invalid_license_key'],
    [403, 'cash_register.receipts_limit'],
    [403, 'cashier.test_data'],
    // Another worker closed the shift; the docs name no code for it.
    [400, 'shift.not_opened'],
    // A code nobody documented, and none at all.
    [400, 'receipt.something_new'],
    [400, undefined],
  ])(
    'keeps the receipt when Checkbox refuses with %s %s, then issues it (#472 T2)',
    async (...refusal) => {
      const [status, code] = refusal;
      const order = await paid();
      checkbox.sellFailure = { status, ...(code !== undefined && { code }) };

      await expect(service().issueSale(order.paymentId)).rejects.toMatchObject({ retryable: true });
      const pending = await receiptOf(order.paymentId);
      expect(pending?.status).toBe('pending');

      checkbox.sellFailure = undefined;
      expect(await service().issueSale(order.paymentId)).toBe('issued');
      expect([...checkbox.receipts.keys()]).toEqual([pending?.id]);
    },
  );

  it.each([
    ['the cashier PIN is refused', 'post', '/cashier/signinPinCode', 403],
    ['the sign-in answer is unreadable', 'post', '/cashier/signinPinCode', 200],
    ['no shift can be opened', 'post', '/shifts', 400],
  ] as const)('keeps the receipt while %s (#472 T2)', async (_case, method, path, status) => {
    // Its register was checked before: only the receipt itself is left to do.
    const receipts = service();
    await receipts.issueSale((await paid()).paymentId);
    await receipts.closeShift({ evenIfPending: true });
    checkbox.revokeTokens();
    const order = await paid();
    server.use(
      http[method](`${FAKE_CHECKBOX_URL}/api/v1${path}`, () =>
        HttpResponse.json({ message: 'no' }, { status }),
      ),
    );

    await expect(receipts.issueSale(order.paymentId)).rejects.toMatchObject({ retryable: true });

    expect((await receiptOf(order.paymentId))?.status).toBe('pending');
  });

  it('reads a refused receipt back before failing it: Checkbox may have it (#472 T4)', async () => {
    const order = await paid();
    checkbox.sellFailure = { status: 503 };
    await expect(service().issueSale(order.paymentId)).rejects.toThrow();
    const row = await receiptOf(order.paymentId);
    // The 503 was a lost answer: the receipt exists. The repeat is refused for another reason.
    checkbox.preload(row?.id ?? '');
    checkbox.sellFailure = { status: 422 };

    expect(await service().issueSale(order.paymentId)).toBe('issued');

    expect(await receiptOf(order.paymentId)).toMatchObject({ status: 'issued' });
    expect(await alertsFor(row?.id)).toEqual([]);
  });

  it('keeps a refused receipt pending while it cannot be read back (#472 T4)', async () => {
    const order = await paid();
    checkbox.sellFailure = { status: 422 };
    server.use(
      http.get(`${FAKE_CHECKBOX_URL}/api/v1/receipts/:id`, () =>
        HttpResponse.json({ message: 'down' }, { status: 502 }),
      ),
    );

    await expect(service().issueSale(order.paymentId)).rejects.toMatchObject({ retryable: true });

    expect((await receiptOf(order.paymentId))?.status).toBe('pending');
  });

  it('never fails a receipt another worker has issued, and sends no alert (#472 T4)', async () => {
    const order = await paid();
    await service().issueSale(order.paymentId);
    const row = await receiptOf(order.paymentId);

    expect(await service().fail(row?.id ?? '', 'ERROR', {})).toBe('already_issued');

    expect(await receiptOf(order.paymentId)).toMatchObject({
      status: 'issued',
      failureReason: null,
    });
    expect(await alertsFor(row?.id)).toEqual([]);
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

    it('refuses the wrong register before any return (#427 TO9)', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      const sells = checkbox.sells;
      checkbox.isTest = false;

      // A new worker process: it has not checked the register yet.
      await expect(service().issueReturn(refundId)).rejects.toBeInstanceOf(WrongRegisterError);

      expect(checkbox.sells).toBe(sells);
      expect((await returnOf(refundId))?.status).toBe('pending');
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

    it('says the money came from the account when staff sent a transfer (#433 R9)', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      await database.db
        .update(refunds)
        .set({ method: 'bank_transfer' })
        .where(eq(refunds.id, refundId));

      expect(await service().issueReturn(refundId)).toBe('issued');

      const row = await returnOf(refundId);
      expect(checkbox.receipts.get(row?.id ?? '')?.payload.payments).toEqual([
        { type: 'CASHLESS', value: TOTAL, label: 'З поточного рахунку' },
      ]);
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
        payload: {
          receiptId: row?.id,
          orderId: order.orderId,
          kind: 'return',
          paymentId: null,
          reason: 'ERROR',
        },
      });
      const sells = checkbox.sells;
      expect(await service().issueReturn(refundId)).toBe('failed');
      expect(checkbox.sells).toBe(sells);
    });

    it('fails a refused return for good (its goods already returned)', async () => {
      const order = await paid();
      await service().issueSale(order.paymentId);
      const refundId = await refunded(order);
      checkbox.sellFailure = { status: 400, code: 'receipt.goods_already_returned' };

      expect(await service().issueReturn(refundId)).toBe('failed');

      expect(await returnOf(refundId)).toMatchObject({
        status: 'failed',
        failureReason: 'receipt.goods_already_returned',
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

  describe('receipts still missing after their jobs gave up (#472 T3)', () => {
    const HOURS = 60 * 60 * 1000;

    beforeEach(async () => {
      // Whatever earlier tests left unfinished is not this test's.
      await database.db.execute(sql`TRUNCATE payments, outbox_events CASCADE`);
    });

    function missing(configured = true) {
      return new MissingReceiptsService(
        database.db,
        configured ? provider() : undefined,
        service(),
        app.get(PaymentsService),
        app.get(RefundsService),
        app.get(OrdersService),
        app.get(OutboxService),
      );
    }

    /** A card payment whose receipt job has given up: its row is `hours` old, still pending. */
    async function waiting(hours: number) {
      const order = await paid();
      const [row] = await database.db
        .insert(fiscalReceipts)
        .values({
          orderId: order.orderId,
          kind: 'sale',
          paymentId: order.paymentId,
          amount: TOTAL,
          createdAt: ago(hours),
        })
        .returning({ id: fiscalReceipts.id });
      return { ...order, receiptId: row?.id ?? '' };
    }

    function ago(hours: number): Date {
      return new Date(Date.now() - hours * HOURS);
    }

    async function reports() {
      const events = await database.db
        .select({ payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, 'fiscal_receipt.overdue'));
      return events.map((event) => event.payload);
    }

    async function numberOf(orderId: string) {
      return (await app.get(OrdersService).numbersFor([orderId])).get(orderId);
    }

    /** The next receipt sent is refused with this code. */
    function refuseNext(code: string) {
      server.use(
        http.post(
          `${FAKE_CHECKBOX_URL}/api/v1/receipts/sell`,
          () => HttpResponse.json({ code, message: 'no' }, { status: 400 }),
          { once: true },
        ),
      );
    }

    it('issues them every hour, under the ID they already have, and tells nobody', async () => {
      const order = await waiting(20);
      const lostAnswer = await waiting(20);
      checkbox.preload(lostAnswer.receiptId);

      await new IssueMissingReceiptsJob(missing()).handle();

      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
      expect((await receiptOf(lostAnswer.paymentId))?.status).toBe('issued');
      expect([...checkbox.receipts.keys()].toSorted()).toEqual(
        [order.receiptId, lostAnswer.receiptId].toSorted(),
      );
      expect(await reports()).toEqual([]);
    });

    it('issues the sale and then the return whose jobs never ran', async () => {
      const order = await paid({ excess: 'duplicate' });
      const refundId = await refunded(order);
      await database.db.update(payments).set({ updatedAt: ago(2) });
      // The money went back days ago; the return waited for its sale receipt.
      await database.db.update(refunds).set({ updatedAt: ago(100) });

      await missing().issueMissing();

      const sale = await receiptOf(order.paymentId);
      expect(sale?.status).toBe('issued');
      expect(await returnOf(refundId)).toMatchObject({
        status: 'issued',
        relatedReceiptId: sale?.id,
      });
    });

    it('finishes a return receipt that was started', async () => {
      const order = await waiting(20);
      const refundId = await refunded(order);
      await service().issueSale(order.paymentId);
      checkbox.sellFailure = { status: 503 };
      await expect(service().issueReturn(refundId)).rejects.toThrow();
      await database.db.update(fiscalReceipts).set({ createdAt: ago(20) });
      checkbox.sellFailure = undefined;

      await missing().issueMissing();

      expect((await returnOf(refundId))?.status).toBe('issued');
    });

    it('leaves alone: new receipts, those over 3 days old, failed ones and COD', async () => {
      await waiting(0.5);
      await waiting(73);
      const failed = await waiting(20);
      await service().fail(failed.receiptId, 'ERROR', {});
      const cod = await paid({ method: 'cod' });
      await refunded(cod);
      // Paid a moment ago: its own job is about to run.
      await paid();
      await database.db
        .update(payments)
        .set({ updatedAt: ago(2) })
        .where(eq(payments.method, 'cod'));
      await database.db.update(refunds).set({ updatedAt: ago(2) });

      await missing().issueMissing();

      expect(checkbox.signIns).toBe(0);
      expect(checkbox.shiftOpens).toBe(0);
    });

    it('goes on past one that Checkbox refuses, and keeps it', async () => {
      const refused = await waiting(21);
      const order = await waiting(20);
      refuseNext('receipt.something_new');

      await missing().issueMissing();

      expect((await receiptOf(refused.paymentId))?.status).toBe('pending');
      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
    });

    it('stops when Checkbox goes away, instead of waiting for every receipt', async () => {
      await waiting(21);
      await waiting(20);
      let sells = 0;
      server.use(
        http.post(`${FAKE_CHECKBOX_URL}/api/v1/receipts/sell`, () => {
          sells += 1;
          return HttpResponse.error();
        }),
      );

      await missing().issueMissing();

      expect(sells).toBe(1);
    });

    it('tries a refused PIN once a pass, not once a receipt', async () => {
      await waiting(80);
      await waiting(20);
      let signIns = 0;
      server.use(
        http.post(`${FAKE_CHECKBOX_URL}/api/v1/cashier/signinPinCode`, () => {
          signIns += 1;
          return HttpResponse.json({ code: 'cashier.invalid_credentials' }, { status: 403 });
        }),
      );

      await missing().report();

      expect(signIns).toBe(1);
      // Nothing is given up: staff could not issue them by hand either.
      expect(await reports()).toMatchObject([
        {
          total: 2,
          receipts: [
            { reason: 'cashier.invalid_credentials', givenUp: false },
            { reason: 'cashier.invalid_credentials', givenUp: false },
          ],
        },
      ]);
    });

    it('reports them to staff in one alert, and gives up after 3 days', async () => {
      const old = await waiting(73);
      const overdue = await waiting(20);
      await waiting(3);
      checkbox.sellFailure = { status: 400, code: 'receipt.something_new' };

      await new ReportMissingReceiptsJob(missing()).handle();

      expect(await reports()).toEqual([
        {
          total: 2,
          receipts: [
            {
              orderNumber: await numberOf(old.orderId),
              kind: 'sale',
              reason: 'receipt.something_new',
              givenUp: true,
            },
            {
              orderNumber: await numberOf(overdue.orderId),
              kind: 'sale',
              reason: 'receipt.something_new',
              givenUp: false,
            },
          ],
        },
      ]);
      expect(await receiptOf(old.paymentId)).toMatchObject({
        status: 'failed',
        failureReason: 'receipt.something_new',
      });
      expect((await receiptOf(overdue.paymentId))?.status).toBe('pending');
      // No second alert for the one given up.
      expect(await alertsFor(old.receiptId)).toEqual([]);
    });

    it.each([
      ['Checkbox has it, still being created', 'stuck'],
      ['it cannot be read back', 'unreadable'],
    ])('never gives up a receipt when %s', async (_case, state) => {
      const order = await waiting(100);
      if (state === 'stuck') {
        checkbox.plan = 'stuck';
        await expect(service().issueSale(order.paymentId)).rejects.toThrow();
      } else {
        checkbox.sellFailure = { status: 400, code: 'receipt.something_new' };
        server.use(
          http.get(`${FAKE_CHECKBOX_URL}/api/v1/receipts/:id`, () =>
            HttpResponse.json({ message: 'down' }, { status: 502 }),
          ),
        );
      }

      await missing().report();

      expect((await receiptOf(order.paymentId))?.status).toBe('pending');
      expect(await reports()).toMatchObject([{ receipts: [{ givenUp: false }] }]);
    });

    it('never gives up a receipt refused because of the register, nor holds up others (#569)', async () => {
      const old = await waiting(100);
      const other = await waiting(90);
      refuseNext('online.need_to_go_offline');

      await missing().report();

      expect((await receiptOf(old.paymentId))?.status).toBe('pending');
      expect((await receiptOf(other.paymentId))?.status).toBe('issued');
      expect(await reports()).toMatchObject([
        { total: 1, receipts: [{ reason: 'online.need_to_go_offline', givenUp: false }] },
      ]);
    });

    it('gives up only as many as the alert lists, the oldest first', async () => {
      const { orderId } = await paid();
      const attempts = await database.db
        .insert(payments)
        .values(
          Array.from({ length: 51 }, () => ({
            orderId,
            method: 'card' as const,
            provider: 'monobank' as const,
            status: 'succeeded' as const,
            amount: TOTAL,
            currency: 'UAH',
            idempotencyKey: randomUUID(),
            expiresAt: new Date(),
            excessReason: 'duplicate' as const,
          })),
        )
        .returning({ id: payments.id });
      await database.db.insert(fiscalReceipts).values(
        attempts.map(({ id }, index) => ({
          orderId,
          kind: 'sale' as const,
          paymentId: id,
          amount: TOTAL,
          createdAt: ago(100 + index),
        })),
      );
      checkbox.sellFailure = { status: 400, code: 'receipt.something_new' };

      await missing().report();

      const [report] = (await reports()) as unknown as { total: number; receipts: unknown[] }[];
      expect([report?.total, report?.receipts.length]).toEqual([51, 50]);
      const left = await database.db
        .select({ paymentId: fiscalReceipts.paymentId })
        .from(fiscalReceipts)
        .where(eq(fiscalReceipts.status, 'pending'));
      expect(left).toEqual([{ paymentId: attempts[0]?.id }]);
    });

    it('says nothing about a COD draft that waits for its parcel', async () => {
      const cod = await paid({ method: 'cod' });
      await database.db.insert(fiscalReceipts).values({
        orderId: cod.orderId,
        kind: 'sale',
        paymentId: cod.paymentId,
        amount: TOTAL,
        waybillNumber: '20450000000001',
        createdAt: ago(100),
      });

      expect(await missing().report()).toBe(0);

      expect((await receiptOf(cod.paymentId))?.status).toBe('pending');
      expect(checkbox.shiftOpens).toBe(0);
    });

    it('sends no alert when the morning pass issues them all, or without a register', async () => {
      const order = await waiting(100);
      expect(await missing(false).report()).toBe(0);
      await missing(false).issueMissing();
      expect(checkbox.signIns).toBe(0);

      expect(await missing().report()).toBe(0);

      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
      expect(await reports()).toEqual([]);
    });
  });

  describe('receipts staff issued by hand (#433 R3)', () => {
    /** A card payment whose receipt Checkbox refused, and staff then issued. */
    async function byHand() {
      const order = await paid();
      checkbox.plan = 'error';
      expect(await service().issueSale(order.paymentId)).toBe('failed');
      checkbox.plan = 'done';
      const receipt = await receiptOf(order.paymentId);
      expect(await recordByHand(app, database.db, receipt)).toBe('recorded');
      checkbox.sells = 0;
      return { ...order, receipt: await receiptOf(order.paymentId) };
    }

    it('no job issues, tries again or reports one, however old it is', async () => {
      await database.db.execute(sql`TRUNCATE payments, outbox_events CASCADE`);
      const order = await byHand();
      const hours = (count: number) => new Date(Date.now() - count * 60 * 60 * 1000);
      const missing = new MissingReceiptsService(
        database.db,
        provider(),
        service(),
        app.get(PaymentsService),
        app.get(RefundsService),
        app.get(OrdersService),
        app.get(OutboxService),
      );
      await database.db.delete(outboxEvents);
      await database.db.update(payments).set({ updatedAt: hours(2) });

      expect(await service().issueSale(order.paymentId)).toBe('already_issued');
      for (const age of [2, 20, 73]) {
        await database.db.update(fiscalReceipts).set({ createdAt: hours(age) });
        await missing.issueMissing();
        expect(await missing.report()).toBe(0);
      }

      expect(checkbox.sells).toBe(0);
      expect(await database.db.select().from(outboxEvents)).toEqual([]);
      const row = await receiptOf(order.paymentId);
      expect(row).toMatchObject({ status: 'issued', fiscalCode: order.receipt?.fiscalCode });
    });

    it('running its failed job again issues no second receipt (retry-failed-jobs)', async () => {
      const order = await paid();
      const redisUrl = redisContainer.getConnectionUrl();
      const runner = new JobRunner([new SaleReceiptJob(service())], {
        redisUrl,
        drainDelaySeconds: 1,
        defaultJobOptions: { attempts: 1 },
      });
      try {
        await runner.start();
        const queue = runner.queue('fiscalization');
        // Checkbox is down until the job gives up; the morning report then gives the receipt up.
        checkbox.sellFailure = { status: 503 };
        const event = {
          eventId: randomUUID(),
          type: 'payment.succeeded',
          aggregateType: 'payment',
          aggregateId: order.paymentId,
          occurredAt: new Date().toISOString(),
          payload: {
            paymentId: order.paymentId,
            orderId: order.orderId,
            provider: 'monobank',
            excessReason: null,
            failureReason: null,
          },
        };
        await queue.add('fiscalization.issue_sale_receipt', event, { jobId: 'sale-1' });
        await vi.waitFor(async () => {
          expect(await queue.getFailedCount()).toBe(1);
        }, 10_000);
        const receipt = await receiptOf(order.paymentId);
        expect(receipt?.status).toBe('pending');
        await service().fail(receipt?.id ?? '', 'not_issued', {});
        expect(await recordByHand(app, database.db, receipt, 'FN-HAND')).toBe('recorded');

        checkbox.sellFailure = undefined;
        checkbox.sells = 0;
        const ignore = () => undefined;
        const argv = ['--id', 'sale-1'];
        expect(await retryFailedJobs(argv, { out: ignore, error: ignore }, redisUrl)).toBe(0);
        await vi.waitFor(async () => {
          expect(await queue.getCompletedCount()).toBe(1);
        }, 10_000);

        expect(checkbox.sells).toBe(0);
        expect(await receiptOf(order.paymentId)).toMatchObject({ fiscalCode: 'FN-HAND' });
      } finally {
        await runner.close();
        await redis.flushAll();
      }
    });

    it('leaves the return of a hand-made sale to staff, and tells them', async () => {
      const order = await byHand();
      const refundId = await refunded(order);

      expect(await service().issueReturn(refundId)).toBe('failed');

      const row = await returnOf(refundId);
      expect(row).toMatchObject({
        status: 'failed',
        failureReason: 'sale_receipt_by_hand',
        relatedReceiptId: order.receipt?.id,
      });
      expect(await alertsFor(row?.id)).toEqual([{ type: 'fiscal_receipt.failed' }]);
      // They record it in turn, and its own job leaves it alone.
      expect(await recordByHand(app, database.db, row)).toBe('recorded');
      expect(await service().issueReturn(refundId)).toBe('already_issued');
      expect(checkbox.sells).toBe(0);
      expect(await alertsFor(row?.id)).toHaveLength(1);
    });

    it('keeps their number when another worker was just sending the same receipt', async () => {
      const order = await paid();
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      server.use(
        http.post(
          `${FAKE_CHECKBOX_URL}/api/v1/receipts/sell`,
          async () => {
            const receipt = await receiptOf(order.paymentId);
            await service().fail(receipt?.id ?? '', 'not_issued', {});
            await recordByHand(app, database.db, receipt, 'FN-FIRST');
            // Answers nothing: Checkbox takes the receipt all the same.
          },
          { once: true },
        ),
      );

      expect(await service().issueSale(order.paymentId)).toBe('already_issued');

      expect(checkbox.sells).toBe(1);
      expect(await receiptOf(order.paymentId)).toMatchObject({ fiscalCode: 'FN-FIRST' });
      // The customer has two: only the log can say so.
      expect(errors).toHaveBeenLastCalledWith(
        expect.objectContaining({ fiscalCode: expect.stringMatching(/^FC-/) as unknown }),
        expect.stringContaining('the customer has two'),
      );
      errors.mockRestore();
    });

    it('cannot be put back in the queue, or recorded without who and the number', async () => {
      const { receipt } = await byHand();
      for (const change of [{ status: 'pending' }, { recordedBy: null }, { fiscalCode: null }]) {
        await expect(
          database.db
            .update(fiscalReceipts)
            .set(change as Partial<typeof fiscalReceipts.$inferInsert>)
            .where(eq(fiscalReceipts.id, receipt?.id ?? '')),
        ).rejects.toMatchObject({ cause: { code: '23514' } });
      }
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

      expect(await service().closeShift()).toBe('closed');

      expect(checkbox.closes).toBe(1);
      expect(checkbox.shiftStatus).toBe('CLOSED');
      // A new receipt then opens a new shift.
      const order = await paid();
      expect(await service().issueSale(order.paymentId)).toBe('issued');
      expect(checkbox.shiftOpens).toBe(1);
    });

    it('never closes the shift of the wrong register (#427 O10)', async () => {
      checkbox.openShift();
      checkbox.isTest = false;

      await expect(service().closeShift()).rejects.toBeInstanceOf(WrongRegisterError);

      expect(checkbox.closes).toBe(0);
      expect(checkbox.shiftStatus).toBe('OPENED');
    });

    it('waits while another worker holds the shift lock (#427 TO8)', async () => {
      checkbox.openShift();
      let closing: Promise<unknown> | undefined;
      await withShiftLock(redis, async () => {
        closing = service().closeShift();
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(checkbox.closes).toBe(0);
      });

      expect(await closing).toBe('closed');
    });

    it('does nothing without an open shift', async () => {
      expect(await service().closeShift()).toBe('no_shift');
      expect(checkbox.closes).toBe(0);
    });

    it('does nothing when the shift is already closed (a retried close)', async () => {
      checkbox.openShift();
      await service().closeShift();

      expect(await service().closeShift()).toBe('no_shift');

      expect(checkbox.closes).toBe(1);
    });

    /** A sale receipt still being issued. */
    async function unfinished() {
      const order = await paid();
      await database.db.insert(fiscalReceipts).values({
        orderId: order.orderId,
        kind: 'sale',
        paymentId: order.paymentId,
        amount: TOTAL,
      });
      return order;
    }

    it('leaves the queue to a receipt still being issued, and closes after it (#472 T12)', async () => {
      checkbox.openShift();
      const order = await unfinished();
      const job = new CloseShiftJob(service());
      const started = Date.now();

      // It fails at once: waiting here would keep that very receipt from being issued.
      await expect(job.handle({}, { jobId: 'close', attempt: 1 })).rejects.toMatchObject({
        retryable: true,
      });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(checkbox.closes).toBe(0);

      expect(await service().issueSale(order.paymentId)).toBe('issued');
      await job.handle({}, { jobId: 'close', attempt: 2 });
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('closes from the sixth try even if a receipt is still pending', async () => {
      checkbox.openShift();
      await unfinished();
      const job = new CloseShiftJob(service());
      const attempt = (number: number) => job.handle({}, { jobId: 'close', attempt: number });

      await expect(attempt(5)).rejects.toMatchObject({ retryable: true });
      expect(checkbox.closes).toBe(0);
      await attempt(6);
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('does not wait for a receipt that is over an hour old', async () => {
      checkbox.openShift();
      const order = await unfinished();
      await database.db
        .update(fiscalReceipts)
        .set({ createdAt: sql`now() - interval '61 minutes'` })
        .where(eq(fiscalReceipts.paymentId, order.paymentId));

      expect(await service().closeShift()).toBe('closed');
    });

    it('retries a refusal: Checkbox still has a transaction to finish', async () => {
      checkbox.openShift();
      checkbox.closeRefusals = 1;

      await expect(service().closeShift()).rejects.toMatchObject({
        retryable: true,
        code: 'cash_register.is_not_ready',
      });
      expect(await service().closeShift()).toBe('closed');
    });

    it.each([
      ['cut off', 200, '{"id":"1","sta'],
      ['empty', 200, ''],
      ['an empty error', 500, ''],
    ])(
      'does not take an answer that is %s for "no shift" (#472 T17)',
      async (_case, status, body) => {
        checkbox.openShift();
        server.use(
          http.get(
            `${FAKE_CHECKBOX_URL}/api/v1/cashier/shift`,
            () => new HttpResponse(body, { status }),
            { once: true },
          ),
        );

        await expect(service().closeShift()).rejects.toMatchObject({ retryable: true });

        expect(checkbox.shiftStatus).toBe('OPENED');
        expect(await service().closeShift()).toBe('closed');
      },
    );

    it('retries a Checkbox outage on close, leaving the shift open, then closes it', async () => {
      checkbox.openShift();
      server.use(
        http.post(`${FAKE_CHECKBOX_URL}/api/v1/shifts/close`, () => HttpResponse.error(), {
          once: true,
        }),
      );

      await expect(service().closeShift()).rejects.toMatchObject({
        retryable: true,
      });
      expect(checkbox.shiftStatus).toBe('OPENED');

      expect(await service().closeShift()).toBe('closed');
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

      await expect(service().closeShift()).rejects.toMatchObject({
        retryable: true,
      });
      expect(await service().closeShift()).toBe('closed');
    });

    it('signs in again when the cached token is revoked before the close', async () => {
      checkbox.openShift();
      // A token from an earlier sign-in, no longer accepted.
      await redis.set('checkbox:token', 'token-revoked', { expiration: { type: 'EX', value: 60 } });

      expect(await service().closeShift()).toBe('closed');

      expect(checkbox.signIns).toBe(1);
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('does nothing without a configured register', async () => {
      checkbox.openShift();
      expect(await service({}, false).closeShift()).toBe('not_configured');
      expect(checkbox.closes).toBe(0);
    });

    it('closes from the scheduled job', async () => {
      checkbox.openShift();
      await new CloseShiftJob(service()).handle({}, { jobId: 'close', attempt: 1 });
      expect(checkbox.shiftStatus).toBe('CLOSED');
    });

    it('runs at 23:45 Kyiv time with 8 attempts', () => {
      expect(new CloseShiftJob(service())).toMatchObject({
        queue: 'fiscalization',
        name: 'fiscalization.close_shift',
        schedule: { pattern: '45 23 * * *', tz: 'Europe/Kyiv' },
        attempts: 8,
      });
    });
  });
});
