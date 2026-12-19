import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { and, eq } from 'drizzle-orm';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { CheckboxProvider } from '../../src/fiscalization/checkbox/checkbox.provider.js';
import { RedisTokenStore } from '../../src/fiscalization/checkbox/token-store.js';
import { CodReceiptsService } from '../../src/fiscalization/cod-receipts.service.js';
import { CodSaleReceiptJob } from '../../src/fiscalization/cod-sale-receipt.job.js';
import { DropCodDraftOnCancelJob } from '../../src/fiscalization/drop-cod-draft-on-cancel.job.js';
import { DropCodDraftOnReturnJob } from '../../src/fiscalization/drop-cod-draft-on-return.job.js';
import { FiscalProviderError } from '../../src/fiscalization/fiscal-provider.js';
import { FiscalReceiptsService } from '../../src/fiscalization/fiscal-receipts.service.js';
import type { FiscalSettings } from '../../src/fiscalization/fiscal-receipts.service.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { RegisterCodDraftJob } from '../../src/fiscalization/register-cod-draft.job.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { createRedisClient } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { ShipmentsService } from '../../src/shipping/shipments.service.js';
import { UNUSED_STORAGE } from '../support/config.js';
import {
  FAKE_CASHIER_PIN,
  FAKE_CHECKBOX_URL,
  FAKE_LICENSE_KEY,
  FakeCheckbox,
} from '../support/fake-checkbox.js';
import { composeImage } from '../support/images.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** Two lines: 2 × 450 UAH and 1 × 100 UAH, minus a 50 UAH discount. */
const TOTAL = 95_000;

describe('COD receipts through the Nova Poshta waybill flow (real Postgres and Redis, fake Checkbox)', () => {
  let database: MigratedDatabase;
  let redisContainer: StartedRedisContainer;
  let redis: RedisClient;
  let app: NestFastifyApplication;
  let checkbox: FakeCheckbox;
  let server: SetupServer;
  let pickupPointId: string;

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
    pickupPointId = (await addPickupPoint(database.db)).id;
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

  function settings(overrides: Partial<FiscalSettings> = {}): FiscalSettings {
    return { taxCodes: [], requireTestRegister: true, codReceipts: true, ...overrides };
  }

  function provider() {
    return new CheckboxProvider({
      baseUrl: FAKE_CHECKBOX_URL,
      licenseKey: FAKE_LICENSE_KEY,
      cashierPin: FAKE_CASHIER_PIN,
      tokens: new RedisTokenStore(redis),
      pollDelaysMs: [5, 5, 5],
    });
  }

  function receipts(overrides: Partial<FiscalSettings> = {}) {
    return new FiscalReceiptsService(
      database.db,
      app.get(OrdersService),
      app.get(PaymentsService),
      app.get(RefundsService),
      redis,
      provider(),
      settings(overrides),
      app.get(OutboxService),
    );
  }

  function cod(overrides: Partial<FiscalSettings> = {}) {
    return new CodReceiptsService(
      database.db,
      provider(),
      settings(overrides),
      app.get(OrdersService),
      app.get(PaymentsService),
      app.get(ShipmentsService),
      receipts(overrides),
    );
  }

  /** A confirmed COD order, its payment not collected yet. */
  async function codOrder(): Promise<{ orderId: string; paymentId: string }> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [shoes, laces] = await database.db
      .insert(productVariants)
      .values([
        { productId: product?.id ?? '', sku: `SNK-${randomUUID()}`, priceAmount: 45_000 },
        { productId: product?.id ?? '', sku: `LACE-${randomUUID()}`, priceAmount: 10_000 },
      ])
      .returning();
    return database.db.transaction(async (tx) => {
      const order = await app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: 'cod',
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
              productName: { uk: 'Кеди білі' },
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
          paymentDueAt: null,
        },
        tx,
      );
      await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
      const [payment] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.orderId, order.id));
      return { orderId: order.id, paymentId: payment?.id ?? '' };
    });
  }

  /** A waybill created at Nova Poshta for the order: COD (payment control) unless told. */
  async function waybill(
    orderId: string,
    options: { codAmount?: number | null } = {},
  ): Promise<{ shipmentId: string; number: string }> {
    const number = `2045${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`;
    const [row] = await database.db
      .insert(shipments)
      .values({
        orderId,
        pickupPointId,
        carrier: 'nova_poshta',
        status: 'created',
        waybillRef: randomUUID(),
        waybillNumber: number,
        weightGrams: 1000,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
        declaredValueAmount: TOTAL,
        codAmount: options.codAmount === undefined ? TOTAL : options.codAmount,
      })
      .returning({ id: shipments.id });
    return { shipmentId: row?.id ?? '', number };
  }

  async function collected(orderId: string): Promise<void> {
    await database.db.transaction((tx) => app.get(PaymentsService).markCodCollected(orderId, tx));
  }

  async function receiptOf(paymentId: string) {
    const [row] = await database.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.paymentId, paymentId));
    return row;
  }

  describe('registering the draft', () => {
    it('registers the order lines under the waybill, paid by one ETTN payment of the COD amount', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);

      expect(await cod().registerDraft(parcel.shipmentId)).toBe('registered');

      const draft = checkbox.draftFor(parcel.number);
      expect(draft?.body).toMatchObject({
        provider: 'novapost',
        receipt_body: {
          payments: [
            { type: 'ETTN', label: 'Експрес-накладна', value: TOTAL, ettn: parcel.number },
          ],
          discounts: [{ type: 'DISCOUNT', mode: 'VALUE', value: 5_000 }],
          delivery: { emails: ['olena@example.com'] },
        },
      });
      const goods = (draft?.body.receipt_body as { goods: { quantity: number }[] }).goods;
      expect(goods.map((good) => good.quantity)).toEqual([2000, 1000]);
      expect(await receiptOf(order.paymentId)).toMatchObject({
        kind: 'sale',
        status: 'pending',
        amount: TOTAL,
        waybillNumber: parcel.number,
        draftRef: draft?.id,
        providerReceiptId: null,
      });
      // A draft is allowed with the shift closed: none is opened for it.
      expect(checkbox.shiftOpens).toBe(0);
    });

    it('registers once: a repeat changes nothing', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);

      expect(await cod().registerDraft(parcel.shipmentId)).toBe('already_registered');

      expect(checkbox.draftCreates).toBe(1);
    });

    it('finds the draft a lost answer created instead of making a second', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.loseNextDraftAnswer = true;

      await expect(cod().registerDraft(parcel.shipmentId)).rejects.toBeInstanceOf(
        FiscalProviderError,
      );
      expect(await cod().registerDraft(parcel.shipmentId)).toBe('registered');

      expect(checkbox.draftCreates).toBe(1);
      expect((await receiptOf(order.paymentId))?.draftRef).toBe(
        checkbox.draftFor(parcel.number)?.id,
      );
    });

    it.each([
      ['a card order’s waybill', { codAmount: null }, {}],
      ['with COD receipts switched off', {}, { codReceipts: false }],
    ])('skips %s: no draft, no row', async (_case, parcelOptions, settingsOverrides) => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId, parcelOptions);

      expect(['skipped', 'not_configured']).toContain(
        await cod(settingsOverrides).registerDraft(parcel.shipmentId),
      );

      expect(checkbox.draftCreates).toBe(0);
      expect(await receiptOf(order.paymentId)).toBeUndefined();
    });

    it('skips a waybill staff cancelled before the job ran', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await database.db
        .update(shipments)
        .set({ status: 'cancelled' })
        .where(eq(shipments.id, parcel.shipmentId));

      expect(await cod().registerDraft(parcel.shipmentId)).toBe('skipped');
      expect(checkbox.draftCreates).toBe(0);
    });

    it('moves the receipt to a new waybill, deleting the old draft', async () => {
      const order = await codOrder();
      const first = await waybill(order.orderId);
      await cod().registerDraft(first.shipmentId);
      await database.db
        .update(shipments)
        .set({ status: 'cancelled' })
        .where(eq(shipments.id, first.shipmentId));
      const second = await waybill(order.orderId);

      expect(await cod().registerDraft(second.shipmentId)).toBe('registered');

      expect(checkbox.draftFor(first.number)).toBeUndefined();
      expect(await receiptOf(order.paymentId)).toMatchObject({
        waybillNumber: second.number,
        draftRef: checkbox.draftFor(second.number)?.id,
      });
    });
  });

  describe('after the parcel is collected', () => {
    it('waits while Checkbox has not fiscalized the draft, then records its receipt', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);

      // Checkbox has not checked the parcel yet: the job retries.
      await expect(cod().recordCollected(order.paymentId)).rejects.toMatchObject({
        name: 'FiscalProviderError',
        retryable: true,
      });
      const receiptId = checkbox.collect(parcel.number);
      expect(await cod().recordCollected(order.paymentId)).toBe('issued');

      expect(await receiptOf(order.paymentId)).toMatchObject({
        status: 'issued',
        providerReceiptId: receiptId,
        fiscalCode: `FC-${receiptId.slice(0, 8)}`,
      });
      expect(await cod().recordCollected(order.paymentId)).toBe('already_issued');
      // Checkbox issued it itself: we never sent a sale receipt.
      expect(checkbox.sells).toBe(0);
    });

    it('waits for a draft not registered yet', async () => {
      const order = await codOrder();
      await collected(order.orderId);

      await expect(cod().recordCollected(order.paymentId)).rejects.toMatchObject({
        name: 'FiscalProviderError',
        retryable: true,
      });
    });

    it.each(['receipt_error', 'cancelled'] as const)(
      'marks the receipt failed and alerts staff when the draft ends %s',
      async (status) => {
        const order = await codOrder();
        const parcel = await waybill(order.orderId);
        await cod().registerDraft(parcel.shipmentId);
        await collected(order.orderId);
        checkbox.settleDraft(parcel.number, status);

        expect(await cod().recordCollected(order.paymentId)).toBe('failed');

        const receipt = await receiptOf(order.paymentId);
        expect(receipt).toMatchObject({ status: 'failed', failureReason: `cod_${status}` });
        const alerts = await database.db
          .select()
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.eventType, 'fiscal_receipt.failed'),
              eq(outboxEvents.aggregateId, receipt?.id ?? ''),
            ),
          );
        expect(alerts).toHaveLength(1);
      },
    );

    it('skips a card payment and does nothing when switched off', async () => {
      const order = await codOrder();
      await collected(order.orderId);

      expect(await cod({ codReceipts: false }).recordCollected(order.paymentId)).toBe(
        'not_configured',
      );
    });

    it('returns a COD refund against the receipt Checkbox issued', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);
      const checkboxReceiptId = checkbox.collect(parcel.number);
      await cod().recordCollected(order.paymentId);
      const [refund] = await database.db
        .insert(refunds)
        .values({
          paymentId: order.paymentId,
          orderId: order.orderId,
          reason: 'order',
          method: 'bank_transfer',
          status: 'succeeded',
          amount: TOTAL,
          currency: 'UAH',
          providerModifiedAt: new Date(),
        })
        .returning();

      expect(await receipts().issueReturn(refund?.id ?? '')).toBe('issued');

      const returned = [...checkbox.receipts.values()].find(
        (receipt) => receipt.payload.related_receipt_id !== undefined,
      );
      expect(returned?.payload.related_receipt_id).toBe(checkboxReceiptId);
      expect(checkbox.draftFor(parcel.number)?.status).toBe('returned');
    });
  });

  describe('a waybill that will not be collected', () => {
    it('deletes the draft at Checkbox and our pending receipt', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('dropped');

      expect(checkbox.draftDeletes).toBe(1);
      expect(checkbox.draftFor(parcel.number)).toBeUndefined();
      expect(await receiptOf(order.paymentId)).toBeUndefined();
      expect(await cod().dropDraft(parcel.shipmentId)).toBe('none');
    });

    it('drops a refused parcel’s draft once Checkbox marked it cancelled', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      checkbox.settleDraft(parcel.number, 'cancelled');

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('dropped');
      expect(checkbox.draftFor(parcel.number)).toBeUndefined();
    });

    it('leaves an issued receipt alone', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);
      checkbox.collect(parcel.number);
      await cod().recordCollected(order.paymentId);

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('none');
      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
    });
  });

  it('does not hold the nightly close for a COD draft waiting for its parcel', async () => {
    const order = await codOrder();
    const parcel = await waybill(order.orderId);
    await cod().registerDraft(parcel.shipmentId);
    checkbox.openShift();

    const started = Date.now();
    expect(await receipts().closeShift({ waitMs: 5_000, pollMs: 20 })).toBe('closed');

    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('wires the jobs to their events, on the fiscalization queue', () => {
    const service = cod();
    const jobs = [
      [new RegisterCodDraftJob(service), 'shipment.waybill_created'],
      [new CodSaleReceiptJob(service), 'payment.succeeded'],
      [new DropCodDraftOnCancelJob(service), 'shipment.cancelled'],
      [new DropCodDraftOnReturnJob(service), 'shipment.returned'],
    ] as const;
    for (const [job, event] of jobs) {
      expect(job.queue).toBe('fiscalization');
      expect(job.consumes.type).toBe(event);
    }
    // About a day of retries: Checkbox checks parcels on its own schedule.
    expect(new CodSaleReceiptJob(service).attempts).toBe(14);
  });
});
