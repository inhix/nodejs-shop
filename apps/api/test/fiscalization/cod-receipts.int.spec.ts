import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { and, eq, sql } from 'drizzle-orm';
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
import { FiscalReceiptsReader } from '../../src/fiscalization/fiscal-receipts.reader.js';
import { FiscalReceiptsService } from '../../src/fiscalization/fiscal-receipts.service.js';
import type { FiscalSettings } from '../../src/fiscalization/fiscal-receipts.service.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { fiscalSettings } from '../../src/fiscalization/fiscalization.module.js';
import { LateCodReceiptJob } from '../../src/fiscalization/late-cod-receipt.job.js';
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
import { recordByHand } from '../support/hand-receipts.js';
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
      app.get(RefundsService),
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

  /** The order's money went back, as staff record it for cash on delivery. */
  async function refunded(order: { orderId: string; paymentId: string }): Promise<string> {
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
      .returning({ id: refunds.id });
    return refund?.id ?? '';
  }

  /** Staff cancel the waybill, here or in Nova Poshta's cabinet. */
  async function cancelWaybill(shipmentId: string): Promise<void> {
    await database.db
      .update(shipments)
      .set({ status: 'cancelled' })
      .where(eq(shipments.id, shipmentId));
  }

  async function returnReceiptOf(refundId: string) {
    const [row] = await database.db
      .select()
      .from(fiscalReceipts)
      .where(eq(fiscalReceipts.refundId, refundId));
    return row;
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

    it('keeps a refused draft failed, and tries again for a new waybill (#423 M5)', async () => {
      const order = await codOrder();
      const first = await waybill(order.orderId);
      checkbox.draftRefusal = 'ettn.wrong_amount';
      expect(await cod().registerDraft(first.shipmentId)).toBe('failed');
      expect(await receiptOf(order.paymentId)).toMatchObject({
        status: 'failed',
        failureReason: 'ettn.wrong_amount',
      });

      // Staff fix the cause. The same waybill stays with them; a new one gets its draft.
      checkbox.draftRefusal = undefined;
      expect(await cod().registerDraft(first.shipmentId)).toBe('failed');
      await cancelWaybill(first.shipmentId);
      const second = await waybill(order.orderId);
      expect(await cod().registerDraft(second.shipmentId)).toBe('registered');

      expect(await receiptOf(order.paymentId)).toMatchObject({
        status: 'pending',
        failureReason: null,
        waybillNumber: second.number,
        draftRef: checkbox.draftFor(second.number)?.id,
      });
    });

    it('keeps the draft for later while the register cannot take it (#472 T2)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.draftRefusal = 'cash_register.is_not_ready';
      await expect(cod().registerDraft(parcel.shipmentId)).rejects.toMatchObject({
        retryable: true,
      });
      expect((await receiptOf(order.paymentId))?.status).toBe('pending');

      checkbox.draftRefusal = undefined;
      expect(await cod().registerDraft(parcel.shipmentId)).toBe('registered');
      expect(checkbox.draftCreates).toBe(1);
    });

    it('leaves a failed receipt of a collected parcel to staff', async () => {
      const order = await codOrder();
      const first = await waybill(order.orderId);
      checkbox.draftRefusal = 'ettn.wrong_amount';
      await cod().registerDraft(first.shipmentId);
      await collected(order.orderId);
      checkbox.draftRefusal = undefined;
      await cancelWaybill(first.shipmentId);
      const second = await waybill(order.orderId);

      expect(await cod().registerDraft(second.shipmentId)).toBe('failed');
      expect(checkbox.draftCreates).toBe(0);
    });

    it('refuses to register on the wrong kind of register (#423 TM5)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.isTest = false;

      await expect(cod().registerDraft(parcel.shipmentId)).rejects.toThrow();

      expect(checkbox.draftCreates).toBe(0);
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

    it('reads statuses in capitals too (#423 TM17)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);
      checkbox.collect(parcel.number);
      checkbox.capitalStatuses = true;

      expect(await cod().recordCollected(order.paymentId)).toBe('issued');
    });

    it('skips a card payment and does nothing when switched off', async () => {
      const order = await codOrder();
      await collected(order.orderId);
      const [card] = await database.db
        .insert(payments)
        .values({
          orderId: order.orderId,
          method: 'card',
          provider: 'monobank',
          providerRef: randomUUID(),
          idempotencyKey: randomUUID(),
          amount: TOTAL,
          status: 'succeeded',
          excessReason: 'duplicate',
          expiresAt: new Date(),
          settledAt: new Date(),
        })
        .returning({ id: payments.id });
      expect(await cod().recordCollected(card?.id ?? '')).toBe('skipped');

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
      const refundId = await refunded(order);

      expect(await receipts().issueReturn(refundId)).toBe('issued');

      const returned = [...checkbox.receipts.values()].find(
        (receipt) => receipt.payload.related_receipt_id !== undefined,
      );
      expect(returned?.payload.related_receipt_id).toBe(checkboxReceiptId);
      expect(checkbox.draftFor(parcel.number)?.status).toBe('returned');
    });
  });

  describe('a receipt issued after the job gave up (#423 M12)', () => {
    async function registered() {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      return { ...order, ...parcel };
    }

    it('records it, and issues the return receipt that waited for it', async () => {
      const order = await registered();
      const travelling = await registered();
      await collected(order.orderId);
      const refundId = await refunded(order);
      expect(await cod().recordLate()).toBe(0);
      expect(await returnReceiptOf(refundId)).toBeUndefined();

      checkbox.collect(order.number);
      expect(await cod().recordLate()).toBe(1);

      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
      expect((await returnReceiptOf(refundId))?.status).toBe('issued');
      expect((await receiptOf(travelling.paymentId))?.status).toBe('pending');
      expect(await cod().recordLate()).toBe(0);
    });

    it('finishes a return receipt that an outage interrupted', async () => {
      const order = await registered();
      await collected(order.orderId);
      const refundId = await refunded(order);
      checkbox.collect(order.number);
      checkbox.sellFailure = { status: 503 };
      await expect(cod().recordLate()).rejects.toMatchObject({ retryable: true });
      expect((await returnReceiptOf(refundId))?.status).toBe('pending');
      await database.db
        .update(fiscalReceipts)
        .set({ createdAt: sql`now() - interval '25 hours'` })
        .where(eq(fiscalReceipts.refundId, refundId));

      checkbox.sellFailure = undefined;
      await cod().recordLate();

      expect((await returnReceiptOf(refundId))?.status).toBe('issued');
    });

    it('goes on past a draft that Checkbox no longer has', async () => {
      const gone = await registered();
      const order = await registered();
      await collected(gone.orderId);
      await collected(order.orderId);
      checkbox.drafts.delete(checkbox.draftFor(gone.number)?.id ?? '');
      checkbox.collect(order.number);

      expect(await cod().recordLate()).toBe(1);

      expect((await receiptOf(order.paymentId))?.status).toBe('issued');
      expect((await receiptOf(gone.paymentId))?.status).toBe('pending');
    });
  });

  describe('a receipt staff issued by hand (#433 R3)', () => {
    it('leaves it alone in every job, and its return to staff', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);
      checkbox.settleDraft(parcel.number, 'receipt_error');
      await cod().recordCollected(order.paymentId);
      const failed = await receiptOf(order.paymentId);
      expect(await recordByHand(app, database.db, failed, 'FN-COD')).toBe('recorded');

      // Whatever happens at Checkbox or to the waybill later.
      checkbox.collect(parcel.number);
      expect(await cod().recordCollected(order.paymentId)).toBe('already_issued');
      expect(await cod().recordLate()).toBe(0);
      expect(await cod().dropDraft(parcel.shipmentId)).toBe('none');
      await cancelWaybill(parcel.shipmentId);
      const second = await waybill(order.orderId);
      expect(await cod().registerDraft(second.shipmentId)).toBe('already_registered');
      expect(checkbox.draftCreates).toBe(1);

      const refundId = await refunded(order);
      expect(await receipts().issueReturn(refundId)).toBe('failed');
      expect(await returnReceiptOf(refundId)).toMatchObject({
        status: 'failed',
        failureReason: 'sale_receipt_by_hand',
      });
      expect(checkbox.sells).toBe(0);
      expect(await receiptOf(order.paymentId)).toMatchObject({
        status: 'issued',
        fiscalCode: 'FN-COD',
        waybillNumber: parcel.number,
      });
    });

    it('registers no new draft when it was recorded while the old draft was being deleted', async () => {
      const order = await codOrder();
      const first = await waybill(order.orderId);
      await cod().registerDraft(first.shipmentId);
      const row = await receiptOf(order.paymentId);
      await receipts().fail(row?.id ?? '', 'cod_cancelled', {});
      await cancelWaybill(first.shipmentId);
      const second = await waybill(order.orderId);
      checkbox.duringDraftDelete = async () => {
        await collected(order.orderId);
        await recordByHand(app, database.db, row, 'FN-MEANWHILE');
      };

      expect(await cod().registerDraft(second.shipmentId)).toBe('already_registered');

      expect(checkbox.draftFor(second.number)).toBeUndefined();
      expect(await receiptOf(order.paymentId)).toMatchObject({
        status: 'issued',
        fiscalCode: 'FN-MEANWHILE',
      });
    });
  });

  describe('a waybill that will not be collected', () => {
    it('drops only the draft of its own waybill (#423 TM3)', async () => {
      const order = await codOrder();
      const first = await waybill(order.orderId);
      await cod().registerDraft(first.shipmentId);
      await cancelWaybill(first.shipmentId);
      const second = await waybill(order.orderId);
      await cod().registerDraft(second.shipmentId);

      expect(await cod().dropDraft(first.shipmentId)).toBe('none');

      expect(checkbox.draftFor(second.number)).toBeDefined();
      expect((await receiptOf(order.paymentId))?.waybillNumber).toBe(second.number);
    });

    it('keeps a receipt another worker moved to a new waybill meanwhile (#423 M10)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      checkbox.duringDraftDelete = async () => {
        await database.db
          .update(fiscalReceipts)
          .set({ waybillNumber: '20450000000001', draftRef: null })
          .where(eq(fiscalReceipts.paymentId, order.paymentId));
      };

      await cod().dropDraft(parcel.shipmentId);

      expect((await receiptOf(order.paymentId))?.waybillNumber).toBe('20450000000001');
    });

    it('drops our receipt when Checkbox has no such draft any more (#423 TM16)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      await cod().registerDraft(parcel.shipmentId);
      checkbox.drafts.clear();

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('dropped');
      expect(await receiptOf(order.paymentId)).toBeUndefined();
    });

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

    it('drops a refused receipt too: nothing was sold (#569)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.draftRefusal = 'ettn.wrong_amount';
      await cod().registerDraft(parcel.shipmentId);

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('dropped');
      expect(await receiptOf(order.paymentId)).toBeUndefined();
    });

    it('keeps the refused receipt of a collected parcel: staff still issue it (#569)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.draftRefusal = 'ettn.wrong_amount';
      await cod().registerDraft(parcel.shipmentId);
      await collected(order.orderId);

      expect(await cod().dropDraft(parcel.shipmentId)).toBe('none');
      expect((await receiptOf(order.paymentId))?.status).toBe('failed');
    });

    it('lists a refused receipt for staff only once its parcel is collected (#569)', async () => {
      const order = await codOrder();
      const parcel = await waybill(order.orderId);
      checkbox.draftRefusal = 'ettn.wrong_amount';
      await cod().registerDraft(parcel.shipmentId);
      const listed = async () =>
        (await app.get(FiscalReceiptsReader).needingStaff()).map((item) => item.orderId);
      const [event] = await database.db
        .select({ payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, (await receiptOf(order.paymentId))?.id ?? ''));
      // The alert needs the payment to tell whether the receipt is due.
      expect(event?.payload).toMatchObject({ paymentId: order.paymentId });

      expect(await listed()).not.toContain(order.orderId);
      await collected(order.orderId);
      expect(await listed()).toContain(order.orderId);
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

    expect(await receipts().closeShift()).toBe('closed');
  });

  it('is switched on by CHECKBOX_COD_RECEIPTS (#423 TM4)', () => {
    const codReceipts = (value?: string) =>
      fiscalSettings(
        parseConfig({
          ...UNUSED_STORAGE,
          NODE_ENV: 'test',
          DATABASE_URL: database.url,
          REDIS_URL: 'redis://127.0.0.1:1',
          ...(value !== undefined && { CHECKBOX_COD_RECEIPTS: value }),
        }),
      ).codReceipts;
    expect([codReceipts('true'), codReceipts('false'), codReceipts()]).toEqual([
      true,
      false,
      false,
    ]);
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
    // A draft waits as long as a receipt for a register that cannot take it (#472).
    expect(new RegisterCodDraftJob(service).attempts).toBe(12);
    expect(new LateCodReceiptJob(service).schedule.pattern).toBe('20 */6 * * *');
  });
});
