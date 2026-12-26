import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { PaymentProviderError } from '../../src/payments/payment-provider.js';
import type {
  PaymentProvider,
  PaymentProviders,
  SettledPayment,
} from '../../src/payments/payment-provider.js';
import { payments, payoutChecks, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { PayoutCheckJob } from '../../src/payments/payout-check.job.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/**
 * Each test checks its own December day, so payments of one never show in another's check. The
 * check runs at 06:00 Kyiv (UTC+2) the next morning.
 */
function december(day: number) {
  const dd = String(day).padStart(2, '0');
  const next = String(day + 1).padStart(2, '0');
  return {
    now: new Date(`2026-12-${next}T04:00:00Z`),
    inDay: new Date(`2026-12-${dd}T10:00:00Z`),
    label: `2026-12-${dd}`,
  };
}

describe('the daily payout check (real Postgres, scripted provider)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let statement: SettledPayment[];
  let down: boolean;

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
    statement = [];
    down = false;
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function job(): PayoutCheckJob {
    const liqpay = {
      name: 'liqpay',
      // Only what it was asked for, as the real ones do.
      settledPayments: (from: Date, to: Date) =>
        down
          ? Promise.reject(new PaymentProviderError('liqpay', 'down', { retryable: true }))
          : Promise.resolve(statement.filter(({ at }) => at === null || (at >= from && at < to))),
    } as unknown as PaymentProvider;
    const providers: PaymentProviders = new Map([['liqpay', liqpay]]);
    return new PayoutCheckJob(
      database.db,
      app.get(PaymentsService),
      app.get(OrdersService),
      providers,
      app.get(OutboxService),
    );
  }

  /** A paid order with a succeeded LiqPay payment taken at `at`. */
  async function paid(amount: number, at: Date): Promise<{ paymentId: string; number: number }> {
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
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: amount })
      .returning();
    const order = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: 'card',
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
              unitPriceAmount: amount,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: new Date(Date.now() + 1_800_000),
        },
        tx,
      ),
    );
    const id = randomUUID();
    await database.db.insert(payments).values({
      id,
      orderId: order.id,
      method: 'card',
      provider: 'liqpay',
      providerRef: id,
      status: 'succeeded',
      amount,
      currency: 'UAH',
      idempotencyKey: randomUUID(),
      expiresAt: new Date(at.getTime() + 1_200_000),
      providerModifiedAt: at,
    });
    return { paymentId: id, number: order.number };
  }

  async function mismatchEvents() {
    const rows = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'payment.payout_mismatch'));
    return rows.map((row) => row.payload as Record<string, unknown>);
  }

  it('run again days later, still checks the day it was due for (#567)', async () => {
    const day = december(1);
    const { paymentId } = await paid(45_000, day.inDay);

    await job().handle({}, { jobId: 'late', attempt: 1, dueAt: day.now });

    expect(await mismatchEvents()).toContainEqual(
      expect.objectContaining({
        day: day.label,
        mismatches: [expect.objectContaining({ kind: 'missing_there', paymentId })],
      }),
    );
    await database.db.delete(outboxEvents);
  });

  describe('days without a run (#581)', () => {
    const run = (day: number) =>
      job().handle({}, { jobId: 'daily', attempt: 1, dueAt: december(day).now });
    const checkedDays = async () =>
      (await database.db.select({ day: payoutChecks.day }).from(payoutChecks))
        .map(({ day }) => Number(day.slice(-2)))
        .sort((a, b) => a - b);

    beforeEach(async () => {
      await database.db.delete(payoutChecks);
    });

    it('are checked by the next run, and alerted once', async () => {
      await run(25);
      const { paymentId } = await paid(45_000, december(26).inDay);
      const before = (await mismatchEvents()).length;

      await run(28);
      await run(28);

      expect(await checkedDays()).toEqual([25, 26, 27, 28]);
      const alerts = (await mismatchEvents()).slice(before);
      expect(alerts).toEqual([
        expect.objectContaining({
          day: december(26).label,
          mismatches: [expect.objectContaining({ paymentId })],
        }),
      ]);
    });

    it('are left alone before the first check ever, and after a week', async () => {
      await run(12);
      expect(await checkedDays()).toEqual([12]);
      await run(28);
      expect(await checkedDays()).toEqual([12, 22, 23, 24, 25, 26, 27, 28]);
    });

    it('never hold up the newest day, and are tried again', async () => {
      await run(25);
      let asked = 0;
      const liqpay = {
        name: 'liqpay',
        settledPayments: () => {
          asked += 1;
          return asked === 1
            ? Promise.resolve([])
            : Promise.reject(new PaymentProviderError('liqpay', 'too old', { retryable: true }));
        },
      } as unknown as PaymentProvider;
      const failing = new PayoutCheckJob(
        database.db,
        app.get(PaymentsService),
        app.get(OrdersService),
        new Map([['liqpay', liqpay]]),
        app.get(OutboxService),
      );
      await expect(
        failing.handle({}, { jobId: 'daily', attempt: 1, dueAt: december(27).now }),
      ).rejects.toBeInstanceOf(PaymentProviderError);
      expect(await checkedDays()).toEqual([25, 27]);

      await run(27);
      expect(await checkedDays()).toEqual([25, 26, 27]);
    });
  });

  it('alerts nothing when both sides agree, and leaves refunded payments out', async () => {
    const day = december(3);
    const matching = await paid(45_000, day.inDay);
    const refunded = await paid(10_000, day.inDay);
    await database.db.insert(refunds).values({
      paymentId: refunded.paymentId,
      orderId:
        (await database.db.select().from(payments).where(eq(payments.id, refunded.paymentId)))[0]
          ?.orderId ?? '',
      reason: 'order',
      method: 'provider',
      status: 'succeeded',
      amount: 10_000,
      currency: 'UAH',
    });
    statement = [
      { paymentId: matching.paymentId, amount: 45_000, at: day.inDay, refunded: false },
      { paymentId: refunded.paymentId, amount: 10_000, at: day.inDay, refunded: true },
    ];
    const before = (await mismatchEvents()).length;

    const results = await job().check(day.now);

    expect(results.get('liqpay')).toEqual([]);
    expect(await mismatchEvents()).toHaveLength(before);
  });

  it('takes a refund by its own way: card, still under way, or bank transfer (#484 X7)', async () => {
    const day = december(15);
    const refund = async (values: Partial<typeof refunds.$inferInsert>) => {
      const { paymentId } = await paid(10_000, day.inDay);
      const [payment] = await database.db.select().from(payments).where(eq(payments.id, paymentId));
      await database.db.insert(refunds).values({
        paymentId,
        orderId: payment?.orderId ?? '',
        reason: 'order',
        method: 'provider',
        status: 'succeeded',
        amount: 10_000,
        currency: 'UAH',
        ...values,
      });
      return paymentId;
    };
    const entry = (paymentId: string, refunded: boolean) => ({
      paymentId,
      amount: 10_000,
      at: day.inDay,
      refunded,
    });
    const transferred = await refund({ method: 'bank_transfer' });
    // LiqPay says `reversed` while it still owes the customer the money (#472 T6).
    const waiting = await refund({ status: 'processing' });
    const running = await refund({ status: 'processing' });
    statement = [entry(transferred, false), entry(waiting, true), entry(running, false)];
    expect((await job().check(day.now)).get('liqpay')).toEqual([]);

    // Neither a refund under way nor a transfer hides money the provider never had.
    statement = [entry(waiting, true)];
    const missing = (await job().check(day.now)).get('liqpay');
    expect(missing?.map(({ kind, paymentId }) => [kind, paymentId]).sort()).toEqual(
      [
        ['missing_there', transferred],
        ['missing_there', running],
      ].sort(),
    );
  });

  it('reports money we did not record, money that never arrived and a different amount', async () => {
    const day = december(5);
    const neverArrived = await paid(45_000, day.inDay);
    const different = await paid(30_000, day.inDay);
    const foreign = randomUUID();
    statement = [
      { paymentId: different.paymentId, amount: 31_000, at: day.inDay, refunded: false },
      { paymentId: foreign, amount: 5_000, at: day.inDay, refunded: false },
    ];

    await job().check(day.now);

    const [event] = (await mismatchEvents()).slice(-1);
    expect(event).toMatchObject({ provider: 'liqpay', day: day.label, total: 3 });
    const mismatches = event?.mismatches as Record<string, unknown>[];
    expect(mismatches).toEqual(
      expect.arrayContaining([
        {
          kind: 'missing_there',
          paymentId: neverArrived.paymentId,
          orderNumber: neverArrived.number,
          providerAmount: null,
          ourAmount: 45_000,
        },
        {
          kind: 'amount',
          paymentId: different.paymentId,
          orderNumber: different.number,
          providerAmount: 31_000,
          ourAmount: 30_000,
        },
        {
          kind: 'missing_here',
          paymentId: foreign,
          orderNumber: null,
          providerAmount: 5_000,
          ourAmount: null,
        },
      ]),
    );
  });

  it('checks only the previous Kyiv day', async () => {
    // Two days earlier: not this run's business.
    await paid(45_000, december(7).inDay);
    const before = (await mismatchEvents()).length;

    await job().check(december(9).now);

    expect(await mismatchEvents()).toHaveLength(before);
  });

  it('finds a payment whose two times fall on different sides of midnight (#423 TM7)', async () => {
    const day = december(23);
    // The Kyiv day, UTC+2 in winter.
    const midnights = [new Date('2026-12-22T22:00:00Z'), new Date('2026-12-23T22:00:00Z')];
    statement = [];
    for (const midnight of midnights) {
      const before = new Date(midnight.getTime() - 5_000);
      const after = new Date(midnight.getTime() + 5_000);
      for (const [ours, theirs] of [
        [before, after],
        [after, before],
      ] as const) {
        const { paymentId } = await paid(45_000, ours);
        statement.push({ paymentId, amount: 45_000, at: theirs, refunded: false });
      }
    }

    expect((await job().check(day.now)).get('liqpay')).toEqual([]);
  });

  it('writes nothing when a provider does not answer, so the retry cannot alert twice', async () => {
    const day = december(11);
    await paid(45_000, day.inDay);
    down = true;
    const before = (await mismatchEvents()).length;

    await expect(job().check(day.now)).rejects.toBeInstanceOf(PaymentProviderError);

    expect(await mismatchEvents()).toHaveLength(before);
  });

  it('writes nothing for one provider when another does not answer', async () => {
    const day = december(13);
    await paid(45_000, day.inDay);
    const liqpay = {
      name: 'liqpay',
      settledPayments: () => Promise.resolve([]),
    } as unknown as PaymentProvider;
    const monobank = {
      name: 'monobank',
      settledPayments: () =>
        Promise.reject(new PaymentProviderError('monobank', 'down', { retryable: true })),
    } as unknown as PaymentProvider;
    const both = new PayoutCheckJob(
      database.db,
      app.get(PaymentsService),
      app.get(OrdersService),
      new Map([
        ['liqpay', liqpay],
        ['monobank', monobank],
      ]),
      app.get(OutboxService),
    );
    const before = (await mismatchEvents()).length;

    // LiqPay alone would report the payment as missing there; monobank fails the run first.
    await expect(both.check(day.now)).rejects.toBeInstanceOf(PaymentProviderError);

    expect(await mismatchEvents()).toHaveLength(before);
  });

  it('writes the alerts of all providers or none, so a retry cannot repeat one (#423 M14)', async () => {
    const day = december(17);
    const foreign = (name: string) =>
      ({
        name,
        settledPayments: () =>
          Promise.resolve([
            { paymentId: randomUUID(), amount: 5_000, at: day.inDay, refunded: false },
          ]),
      }) as unknown as PaymentProvider;
    const outbox = app.get(OutboxService);
    let writes = 0;
    const failsOnce = {
      write: (...args: Parameters<OutboxService['write']>) => {
        writes += 1;
        return writes === 2 ? Promise.reject(new Error('database gone')) : outbox.write(...args);
      },
    } as unknown as OutboxService;
    const both = new PayoutCheckJob(
      database.db,
      app.get(PaymentsService),
      app.get(OrdersService),
      new Map([
        ['liqpay', foreign('liqpay')],
        ['monobank', foreign('monobank')],
      ]),
      failsOnce,
    );
    const before = (await mismatchEvents()).length;

    await expect(both.check(day.now)).rejects.toThrow('database gone');
    expect(await mismatchEvents()).toHaveLength(before);

    await both.check(day.now);
    expect(await mismatchEvents()).toHaveLength(before + 2);
  });

  it('logs the differences that do not fit in the alert (#423 M14)', async () => {
    const day = december(19);
    statement = Array.from({ length: 51 }, () => ({
      paymentId: randomUUID(),
      amount: 5_000,
      at: day.inDay,
      refunded: false,
    }));
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const all = (await job().check(day.now)).get('liqpay') ?? [];
      const [event] = (await mismatchEvents()).slice(-1);
      expect(event).toMatchObject({ total: 51 });
      expect(event?.mismatches).toHaveLength(50);
      expect(logged.mock.calls).toEqual([
        [expect.objectContaining({ mismatches: 51, unlisted: [all[50]] }), 'Payouts differ'],
      ]);
    } finally {
      logged.mockRestore();
    }
  });

  it('runs at 06:00 Kyiv time in the payments queue', () => {
    expect(job()).toMatchObject({
      queue: 'payments',
      name: 'payments.check_payouts',
      schedule: { pattern: '0 6 * * *', tz: 'Europe/Kyiv' },
    });
  });
});
