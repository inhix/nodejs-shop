import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { PaymentMethod } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { inventoryReservations, stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { CompleteDeliveredJob } from '../../src/orders/complete-delivered.job.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import {
  NovaPoshtaProvider,
  TRACKING_BATCH,
} from '../../src/shipping/nova-poshta/nova-poshta.provider.js';
import { ParcelTrackingJob } from '../../src/shipping/parcel-tracking.job.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const NOVA_POSHTA = 'https://novaposhta.test';
const TOTAL = 90_000;

interface TrackingRow {
  Number: string;
  StatusCode: string;
  Status: string;
  LastCreatedOnTheBasisNumber?: string;
}

describe('parcel tracking and completion (real Postgres, fake Nova Poshta)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let novaPoshta: SetupServer;
  let job: ParcelTrackingJob;
  /** What the fake says about each waybill number. */
  const statuses = new Map<string, TrackingRow>();
  const asked: string[][] = [];
  /** Nova Poshta refuses a whole call that names one of these. */
  const refused = new Set<string>();
  let counter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
    novaPoshta = setupServer(
      http.post(`${NOVA_POSHTA}/v2.0/json/`, async ({ request }) => {
        const body = (await request.json()) as {
          methodProperties: { Documents: { DocumentNumber: string }[] };
        };
        const numbers = body.methodProperties.Documents.map((doc) => doc.DocumentNumber);
        asked.push(numbers);
        if (numbers.some((number) => refused.has(number))) {
          return HttpResponse.json({ success: false, data: [], errorCodes: ['20000000001'] });
        }
        return HttpResponse.json({
          success: true,
          data: numbers.flatMap((number) => {
            const row = statuses.get(number);
            return row === undefined ? [] : [row];
          }),
          errors: [],
          warnings: [],
          info: [],
          messageCodes: [],
          errorCodes: [],
          warningCodes: [],
          infoCodes: [],
        });
      }),
    );
    novaPoshta.listen({ onUnhandledFrame: 'error' });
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
    // The worker's job, around the API's services (the API itself runs no jobs).
    job = new ParcelTrackingJob(
      database.db,
      new NovaPoshtaProvider({
        baseUrl: NOVA_POSHTA,
        apiKey: 'np-test-key',
        sender: {
          ref: 's',
          contactRef: 'c',
          cityRef: 'city',
          addressRef: 'branch',
          phone: '+380671112233',
        },
      }),
      app.get(OrdersService),
      app.get(InventoryService),
      app.get(PaymentsService),
      app.get(OutboxService),
    );
  });

  afterEach(() => {
    statuses.clear();
    refused.clear();
    asked.length = 0;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    novaPoshta.close();
    await app.close();
    await database.stop();
  });

  /** A packed order with a created waybill, as 4f leaves it. */
  async function shipped(
    paymentMethod: PaymentMethod,
  ): Promise<{ orderId: string; waybill: string; shipmentId: string }> {
    const point = await addPickupPoint(database.db);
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
    const variantId = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand: 5 });
    const orderId = await database.db.transaction(async (tx) => {
      const service = app.get(OrdersService);
      const order = await service.placeOrder(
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
              variantId,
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
      await app.get(InventoryService).reserve(order.id, [{ variantId, quantity: 1 }], tx);
      if (paymentMethod === 'cod') {
        await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
      } else {
        await service.applyEvent(
          order.id,
          { type: 'payment_succeeded', actor: 'system', amount: TOTAL, currency: 'UAH' },
          null,
          tx,
        );
      }
      await service.applyEvent(order.id, { type: 'fulfilment_started', actor: 'staff' }, null, tx);
      return order.id;
    });
    counter += 1;
    const waybill = String(20_600_000_000_000 + counter);
    const [shipment] = await database.db
      .insert(shipments)
      .values({
        orderId,
        pickupPointId: point.id,
        carrier: 'nova_poshta',
        status: 'created',
        waybillRef: randomUUID(),
        waybillNumber: waybill,
        weightGrams: 1_000,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 10,
        declaredValueAmount: TOTAL,
        codAmount: paymentMethod === 'cod' ? TOTAL : null,
      })
      .returning();
    return { orderId, waybill, shipmentId: shipment?.id ?? '' };
  }

  const say = (number: string, StatusCode: string, extra: Partial<TrackingRow> = {}) => {
    statuses.set(number, { Number: number, StatusCode, Status: `status ${StatusCode}`, ...extra });
  };

  async function orderStatus(orderId: string) {
    const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
    return row?.status;
  }

  async function shipmentOf(id: string) {
    const [row] = await database.db.select().from(shipments).where(eq(shipments.id, id));
    return row;
  }

  async function activeReservations(orderId: string) {
    return (
      await database.db
        .select()
        .from(inventoryReservations)
        .where(
          and(
            eq(inventoryReservations.orderId, orderId),
            eq(inventoryReservations.status, 'active'),
          ),
        )
    ).length;
  }

  /** Pieces on hand of the order's one product; `shipped` starts with 5. */
  async function onHand(orderId: string) {
    const [row] = await database.db
      .select({ onHand: stockLevels.onHand })
      .from(stockLevels)
      .innerJoin(inventoryReservations, eq(inventoryReservations.variantId, stockLevels.variantId))
      .where(eq(inventoryReservations.orderId, orderId));
    return row?.onHand;
  }

  async function events(type: string, orderId: string) {
    const rows = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, type));
    return rows.filter((row) => (row.payload as { orderId: string }).orderId === orderId);
  }

  it('ships the order and takes its stock once the carrier has the parcel', async () => {
    const parcel = await shipped('card');
    say(parcel.waybill, '5');

    await job.run();

    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'in_transit',
      carrierStatusCode: '5',
      carrierStatus: 'status 5',
    });
    expect(await orderStatus(parcel.orderId)).toBe('shipped');
    expect(await activeReservations(parcel.orderId)).toBe(0);
    // Gone from the shelf, not back on sale (TS1 of #470).
    expect(await onHand(parcel.orderId)).toBe(4);
    expect(await events('shipment.accepted', parcel.orderId)).toHaveLength(1);
  });

  it('follows it to the branch and to the customer; a COD payment is then collected', async () => {
    const parcel = await shipped('cod');
    say(parcel.waybill, '7');
    await job.run();
    expect((await shipmentOf(parcel.shipmentId))?.status).toBe('arrived');
    expect(await orderStatus(parcel.orderId)).toBe('shipped');

    say(parcel.waybill, '9');
    await job.run();

    expect((await shipmentOf(parcel.shipmentId))?.status).toBe('delivered');
    expect(await orderStatus(parcel.orderId)).toBe('delivered');
    const [payment] = await database.db
      .select()
      .from(payments)
      .where(eq(payments.orderId, parcel.orderId));
    expect(payment?.status).toBe('succeeded');
    expect(payment?.settledAt).toBeNull();
    expect(await events('payment.succeeded', parcel.orderId)).toHaveLength(1);
    expect(await events('shipment.delivered', parcel.orderId)).toHaveLength(1);
  });

  it('applies the missed step when a parcel is first seen already collected', async () => {
    const parcel = await shipped('card');
    say(parcel.waybill, '9');

    await job.run();

    expect(await orderStatus(parcel.orderId)).toBe('delivered');
    expect(await activeReservations(parcel.orderId)).toBe(0);
  });

  it.each([
    ['cod', 'returned'],
    ['card', 'refund_pending'],
  ] as const)(
    'tracks a refused %s parcel back to the shop on its return waybill',
    async (method, final) => {
      const parcel = await shipped(method);
      const back = `9${parcel.waybill.slice(1)}`;
      say(parcel.waybill, '103', { LastCreatedOnTheBasisNumber: back });

      await job.run();

      expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
        status: 'returning',
        returnWaybillNumber: back,
      });
      expect(await orderStatus(parcel.orderId)).toBe('shipped');

      say(back, '5');
      await job.run();
      // The return waybill is asked about now, not the original.
      expect(asked.at(-1)).toContain(back);
      expect(asked.at(-1)).not.toContain(parcel.waybill);
      expect((await shipmentOf(parcel.shipmentId))?.status).toBe('returning');

      say(back, '9');
      await job.run();

      expect((await shipmentOf(parcel.shipmentId))?.status).toBe('returned');
      expect(await orderStatus(parcel.orderId)).toBe(final);
      expect(await events('shipment.returned', parcel.orderId)).toHaveLength(1);
    },
  );

  it('takes the return waybill when Nova Poshta names it only later (TS6 of #470)', async () => {
    const parcel = await shipped('cod');
    const back = `9${parcel.waybill.slice(1)}`;
    say(parcel.waybill, '103');
    await job.run();
    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'returning',
      returnWaybillNumber: null,
    });

    say(parcel.waybill, '103', { LastCreatedOnTheBasisNumber: back });
    await job.run();
    say(back, '9');
    await job.run();

    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'returned',
      returnWaybillNumber: back,
    });
    expect(await orderStatus(parcel.orderId)).toBe('returned');
  });

  it('leaves a waybill that staff deleted while Nova Poshta was asked (TS7 of #470)', async () => {
    const parcel = await shipped('cod');
    say(parcel.waybill, '5');

    const held = gate();
    const locked = gate();
    const deleting = database.db.transaction(async (tx) => {
      await tx
        .update(shipments)
        .set({ status: 'cancelled' })
        .where(eq(shipments.id, parcel.shipmentId));
      locked.open();
      await held.opened;
    });
    await locked.opened;
    const run = job.run();
    await waitForLockWaiters(database.db, 1);
    held.open();
    await deleting;
    await run;

    expect((await shipmentOf(parcel.shipmentId))?.status).toBe('cancelled');
    expect(await orderStatus(parcel.orderId)).toBe('fulfilling');
    expect(await activeReservations(parcel.orderId)).toBe(1);
  });

  it('reports a parcel that left although its order was cancelled (#470 S2)', async () => {
    const parcel = await shipped('cod');
    await database.db.transaction((tx) =>
      app
        .get(OrdersService)
        .applyEvent(parcel.orderId, { type: 'cancel_requested', actor: 'staff' }, null, tx),
    );
    const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
    say(parcel.waybill, '5');

    try {
      await job.run();

      expect(error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          shipmentId: parcel.shipmentId,
          orderId: parcel.orderId,
          event: 'parcel_accepted',
          orderStatus: 'cancelled',
        }),
        'Tracking could not move the order',
      );
      expect(await orderStatus(parcel.orderId)).toBe('cancelled');
      expect((await shipmentOf(parcel.shipmentId))?.status).toBe('in_transit');

      // An order already shipped is the normal case when its parcel moves on: not reported.
      const normal = await shipped('card');
      statuses.clear();
      say(normal.waybill, '5');
      await job.run();
      say(normal.waybill, '7');
      await job.run();
      expect(await orderStatus(normal.orderId)).toBe('shipped');
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it('cancels a waybill deleted outside the shop, and marks a destroyed parcel lost', async () => {
    const deleted = await shipped('card');
    const destroyed = await shipped('card');
    say(deleted.waybill, '2');
    say(destroyed.waybill, '124');

    await job.run();

    expect((await shipmentOf(deleted.shipmentId))?.status).toBe('cancelled');
    expect((await shipmentOf(destroyed.shipmentId))?.status).toBe('lost');
    expect(await orderStatus(deleted.orderId)).toBe('fulfilling');
    expect(await events('shipment.lost', destroyed.orderId)).toHaveLength(1);
    // As when staff cancel it: the COD receipt draft is dropped (#423 M11).
    expect(await events('shipment.cancelled', deleted.orderId)).toHaveLength(1);
  });

  it.each(['card', 'cod'] as const)(
    'counts a %s parcel first seen destroyed as handed over: its goods are gone (#470 S8)',
    async (paymentMethod) => {
      const parcel = await shipped(paymentMethod);
      say(parcel.waybill, '124');

      await job.run();
      await job.run();

      expect(await orderStatus(parcel.orderId)).toBe('shipped');
      expect(await activeReservations(parcel.orderId)).toBe(0);
      expect(await onHand(parcel.orderId)).toBe(4);
      expect(await events('shipment.lost', parcel.orderId)).toHaveLength(1);
      // Neither step puts the goods back on sale: no cancel, and closing keeps the stock.
      const event = (type: 'cancel_requested' | 'parcel_returned') =>
        database.db.transaction((tx) =>
          app.get(OrdersService).applyEvent(parcel.orderId, { type, actor: 'staff' }, null, tx),
        );
      expect((await event('cancel_requested')).ok).toBe(false);
      expect((await event('parcel_returned')).ok).toBe(true);
      expect(await onHand(parcel.orderId)).toBe(4);
    },
  );

  it('takes the stock once when a parcel on its way is destroyed (#470 S8)', async () => {
    const parcel = await shipped('card');
    say(parcel.waybill, '5');
    await job.run();
    say(parcel.waybill, '124');
    await job.run();

    expect(await onHand(parcel.orderId)).toBe(4);
    expect(await events('order.shipped', parcel.orderId)).toHaveLength(1);
  });

  /** A parcel refused by the customer, on its way back on a waybill of its own. */
  async function onItsWayBack() {
    const parcel = await shipped('card');
    const back = `9${parcel.waybill.slice(1)}`;
    say(parcel.waybill, '103', { LastCreatedOnTheBasisNumber: back });
    await job.run();
    return { ...parcel, back };
  }

  it('marks a parcel destroyed on its way back lost, and alerts staff (#470 S7)', async () => {
    const parcel = await onItsWayBack();
    say(parcel.back, '124');

    await job.run();
    await job.run();

    expect((await shipmentOf(parcel.shipmentId))?.status).toBe('lost');
    expect(await orderStatus(parcel.orderId)).toBe('shipped');
    expect(await events('shipment.lost', parcel.orderId)).toHaveLength(1);
  });

  it.each([
    ['deleted', ['2']],
    ['not found twice in a row', ['3', '3']],
  ])('hands a return waybill %s over to staff, once (#470 S7)', async (_name, codes) => {
    const parcel = await onItsWayBack();
    for (const statusCode of codes) {
      expect((await shipmentOf(parcel.shipmentId))?.trackingStoppedAt).toBeNull();
      say(parcel.back, statusCode);
      await job.run();
    }
    asked.length = 0;
    await job.run();

    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'returning',
      trackingStoppedAt: expect.any(Date) as Date,
    });
    expect(asked.flat()).not.toContain(parcel.back);
    expect(await events('shipment.tracking_stopped', parcel.orderId)).toMatchObject([
      { payload: { reason: 'waybill_gone' } },
    ]);
  });

  it('goes on tracking after a single "not found"', async () => {
    const parcel = await onItsWayBack();
    for (const statusCode of ['3', '5', '3', '9']) {
      say(parcel.back, statusCode);
      await job.run();
    }

    expect((await shipmentOf(parcel.shipmentId))?.status).toBe('returned');
    expect(await events('shipment.tracking_stopped', parcel.orderId)).toEqual([]);
  });

  it('keeps a sent parcel whose waybill is gone, instead of calling it cancelled (#433 R2)', async () => {
    const parcel = await shipped('cod');
    say(parcel.waybill, '5');
    await job.run();
    say(parcel.waybill, '2');

    await job.run();

    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'in_transit',
      trackingStoppedAt: expect.any(Date) as Date,
    });
    expect(await events('shipment.cancelled', parcel.orderId)).toEqual([]);
    expect(await events('shipment.tracking_stopped', parcel.orderId)).toHaveLength(1);
  });

  it('hands a parcel over to staff once when two runs overlap', async () => {
    const parcel = await onItsWayBack();
    say(parcel.back, '2');

    // Both have read the parcel as tracked before either writes.
    const held = gate();
    const locked = gate();
    const holder = database.db.transaction(async (tx) => {
      await tx.select().from(shipments).where(eq(shipments.id, parcel.shipmentId)).for('update');
      locked.open();
      await held.opened;
    });
    await locked.opened;
    const runs = Promise.all([job.run(), job.run()]);
    await waitForLockWaiters(database.db, 2);
    held.open();
    await holder;
    await runs;

    expect(await events('shipment.tracking_stopped', parcel.orderId)).toHaveLength(1);
  });

  it('logs the follow-on waybill of a redirected parcel, but not a return one (#470 S4)', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    try {
      const parcel = await shipped('card');
      say(parcel.waybill, '104', { LastCreatedOnTheBasisNumber: '20600000999999' });
      await onItsWayBack();
      const collected = await shipped('card');
      say(collected.waybill, '106', { LastCreatedOnTheBasisNumber: '20600000888888' });
      await job.run();

      const followOn = warn.mock.calls.filter(([, message]) =>
        String(message).startsWith('Nova Poshta made another waybill'),
      );
      expect(followOn.length).toBeGreaterThan(0);
      for (const [fields] of followOn) {
        expect(fields).toEqual({
          shipmentId: parcel.shipmentId,
          orderId: parcel.orderId,
          statusCode: '104',
          followOnWaybillNumber: '20600000999999',
        });
      }
      expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
        status: 'in_transit',
        returnWaybillNumber: null,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the status for an unknown code, and changes nothing on a repeat', async () => {
    const parcel = await shipped('card');
    say(parcel.waybill, '999');
    await job.run();
    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'created',
      carrierStatusCode: '999',
    });

    say(parcel.waybill, '5');
    await job.run();
    await job.run();

    expect(await events('shipment.accepted', parcel.orderId)).toHaveLength(1);
    expect((await shipmentOf(parcel.shipmentId))?.lastTrackedAt).not.toBeNull();
  });

  it('still follows a slow parcel after 59 days (TS10 of #470)', async () => {
    const parcel = await shipped('card');
    await database.db
      .update(shipments)
      .set({ createdAt: sql`now() - interval '59 days'` })
      .where(eq(shipments.id, parcel.shipmentId));
    say(parcel.waybill, '5');

    await job.run();

    expect(await shipmentOf(parcel.shipmentId)).toMatchObject({
      status: 'in_transit',
      trackingStoppedAt: null,
    });
  });

  it('goes on with the other parcels when one fails, and then reports it (#470 S9)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const odd = await shipped('card');
    const next = await shipped('card');
    say(odd.waybill, '5');
    say(next.waybill, '5');
    const orders = app.get(OrdersService);
    const applyEvent = orders.applyEvent.bind(orders);
    vi.spyOn(orders, 'applyEvent').mockImplementation((orderId, ...rest) =>
      orderId === odd.orderId
        ? Promise.reject(new Error('odd parcel'))
        : applyEvent(orderId, ...rest),
    );

    await expect(job.run()).rejects.toThrow('1 parcels and 0 calls');

    expect(await orderStatus(next.orderId)).toBe('shipped');
    // Nothing of its change was kept, and it goes to the back of the line.
    expect(await shipmentOf(odd.shipmentId)).toMatchObject({ status: 'created' });
    expect((await shipmentOf(odd.shipmentId))?.lastTrackedAt).not.toBeNull();
  });

  it('asks about the parcels behind a call Nova Poshta refuses (#470 S9)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // Never tracked, so they come first, by ID: a full call, and one parcel behind it.
    const first = await shipped('card');
    const others = [first.shipmentId];
    // Ten at a time: one by one takes long on a busy computer.
    while (others.length < TRACKING_BATCH) {
      const more = Array.from({ length: Math.min(10, TRACKING_BATCH - others.length) }, () =>
        shipped('card'),
      );
      others.push(...(await Promise.all(more)).map(({ shipmentId }) => shipmentId));
    }
    const last = await shipped('card');
    say(last.waybill, '5');
    refused.add(first.waybill);

    await expect(job.run()).rejects.toThrow('0 parcels and 1 calls');

    expect(await orderStatus(last.orderId)).toBe('shipped');
    expect((await shipmentOf(first.shipmentId))?.lastTrackedAt).toBeNull();
    await database.db.delete(shipments).where(inArray(shipments.id, others));
  });

  it('stops tracking a parcel unfinished after 60 days', async () => {
    const parcel = await shipped('card');
    await database.db
      .update(shipments)
      .set({ createdAt: sql`now() - interval '61 days'` })
      .where(eq(shipments.id, parcel.shipmentId));
    say(parcel.waybill, '5');

    const result = await job.run();

    expect(result.stopped).toBeGreaterThanOrEqual(1);
    expect((await shipmentOf(parcel.shipmentId))?.trackingStoppedAt).not.toBeNull();
    expect(asked.flat()).not.toContain(parcel.waybill);
    await job.run();
    expect(await events('shipment.tracking_stopped', parcel.orderId)).toMatchObject([
      { payload: { shipmentId: parcel.shipmentId, reason: 'too_long' } },
    ]);
  });

  describe('completing delivered orders (return period)', () => {
    it('completes orders past their return period, and no others', async () => {
      const old = await shipped('card');
      const recent = await shipped('card');
      say(old.waybill, '9');
      say(recent.waybill, '9');
      await job.run();
      await database.db
        .update(orders)
        .set({ statusChangedAt: sql`now() - interval '16 days'` })
        .where(eq(orders.id, old.orderId));
      await database.db
        .update(orders)
        .set({ statusChangedAt: sql`now() - interval '13 days'` })
        .where(eq(orders.id, recent.orderId));

      const completed = await new CompleteDeliveredJob(app.get(OrdersService)).complete(new Date());

      expect(completed).toBeGreaterThanOrEqual(1);
      expect(await orderStatus(old.orderId)).toBe('completed');
      expect(await orderStatus(recent.orderId)).toBe('delivered');
    });

    it('gives the whole 14th day, in Kyiv time (#472 T19)', async () => {
      const deliveredAt = async (when: string) => {
        const order = await shipped('card');
        say(order.waybill, '9');
        await job.run();
        await database.db
          .update(orders)
          .set({ statusChangedAt: new Date(when) })
          .where(eq(orders.id, order.orderId));
        return order.orderId;
      };
      // 1 December 23:59 and 2 December 00:30 in Kyiv.
      const first = await deliveredAt('2026-12-01T21:59:00Z');
      const second = await deliveredAt('2026-12-01T22:30:00Z');
      const nightly = new CompleteDeliveredJob(app.get(OrdersService));

      // The 04:00 run of 15 December, one at 00:30 on the 16th, and the 04:00 run of the 17th.
      await nightly.complete(new Date('2026-12-15T02:00:00Z'));
      expect(await orderStatus(first)).toBe('delivered');
      await nightly.complete(new Date('2026-12-15T22:30:00Z'));
      expect([await orderStatus(first), await orderStatus(second)]).toEqual([
        'completed',
        'delivered',
      ]);
      await nightly.complete(new Date('2026-12-16T02:00:00Z'));
      expect(await orderStatus(second)).toBe('delivered');
      await nightly.complete(new Date('2026-12-17T02:00:00Z'));
      expect(await orderStatus(second)).toBe('completed');
    });

    it('runs nightly at 04:00 Kyiv time; tracking every 2 hours', () => {
      expect(new CompleteDeliveredJob(app.get(OrdersService)).schedule).toEqual({
        pattern: '0 4 * * *',
        tz: 'Europe/Kyiv',
      });
      expect(job.schedule).toEqual({ pattern: '0 */2 * * *', tz: 'Europe/Kyiv' });
    });
  });
});
