import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminOrderSchema,
  adminShipmentSchema,
  bulkShipmentResponseSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { PaymentMethod, Role, ShipmentStatus } from '@shop/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { CreateWaybillJob } from '../../src/shipping/create-waybill.job.js';
import { ShipmentsService } from '../../src/shipping/shipments.service.js';
import { pickupPoints, shipments } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const NOVA_POSHTA = 'https://novaposhta.test';
const PASSWORD = 'correct horse battery staple';
const TOTAL = 125_050;

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/nova-poshta/${name}`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
const RECIPIENT = fixture('counterparty-save.json');
const WAYBILL = fixture('waybill-save.json');
const refusal = (code: string) => ({
  success: false,
  data: [],
  errors: ['refused'],
  warnings: [],
  info: [],
  messageCodes: [],
  errorCodes: [code],
  warningCodes: [],
  infoCodes: [],
});

const PARCEL = { weightKg: 1.5, lengthCm: 30, widthCm: 20, heightCm: 10 };

type TrackingEvent = 'parcel_accepted' | 'parcel_delivered' | 'parcel_returned';

interface Sent {
  modelName: string;
  calledMethod: string;
  methodProperties: Record<string, unknown>;
}

describe('waybills (real Postgres, fake Nova Poshta)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let novaPoshta: SetupServer;
  let staff: { id: string; session: string };
  let customer: { session: string };
  const sent: Sent[] = [];
  let waybillCounter = 0;
  /** What the fake answers next, by method; a Response for outages. */
  let answers: Record<string, (Record<string, unknown> | Response)[]> = {};
  /** Runs once while the next waybill call is in flight, before it is answered. */
  let duringWaybill: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    database = await createTestDatabase();
    novaPoshta = setupServer(
      http.post(`${NOVA_POSHTA}/v2.0/json/`, async ({ request }) => {
        const body = (await request.json()) as Sent;
        sent.push(body);
        if (body.modelName === 'InternetDocumentGeneral' && body.calledMethod === 'save') {
          const hook = duringWaybill;
          duringWaybill = undefined;
          await hook?.();
        }
        const next = (
          answers[`${body.modelName}.${body.calledMethod}`] ?? answers[body.modelName]
        )?.shift();
        if (next === undefined) {
          if (body.modelName === 'CounterpartyGeneral') return HttpResponse.json(RECIPIENT);
          if (body.calledMethod === 'delete') {
            return HttpResponse.json({
              ...WAYBILL,
              data: [{ Ref: body.methodProperties.DocumentRefs }],
            });
          }
          // A new number per waybill, as Nova Poshta gives.
          waybillCounter += 1;
          const [row] = WAYBILL.data as Record<string, unknown>[];
          return HttpResponse.json({
            ...WAYBILL,
            data: [{ ...row, IntDocNumber: String(20_600_000_000_000 + waybillCounter) }],
          });
        }
        return next instanceof Response ? next : HttpResponse.json(next);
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
        NOVA_POSHTA_API_KEY: 'np-test-key',
        NOVA_POSHTA_API_URL: NOVA_POSHTA,
        NOVA_POSHTA_SENDER_REF: 'sender-ref',
        NOVA_POSHTA_SENDER_CONTACT_REF: 'sender-contact-ref',
        NOVA_POSHTA_SENDER_CITY_REF: 'sender-city-ref',
        NOVA_POSHTA_SENDER_ADDRESS_REF: 'sender-branch-ref',
        NOVA_POSHTA_SENDER_PHONE: '+380671112233',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    staff = await signIn('staff');
    customer = await signIn('customer');
  });

  afterEach(() => {
    sent.length = 0;
    answers = {};
    duringWaybill = undefined;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    novaPoshta.close();
    await app.close();
    await database.stop();
  });

  async function signIn(role: Role): Promise<{ id: string; session: string }> {
    const email = `${role}-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'T',
        lastName: 'T',
        role,
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return {
      id: user?.id ?? '',
      session: await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token),
    };
  }

  /** A one-item order to a fresh pickup point, as checkout places it; packing unless told otherwise. */
  async function order(
    paymentMethod: PaymentMethod,
    options: {
      kind?: 'branch' | 'locker';
      total?: number;
      packing?: boolean;
      withPoint?: boolean;
    } = {},
  ): Promise<{ id: string; number: number; pointId: string }> {
    const total = options.total ?? TOTAL;
    const point = await addPickupPoint(database.db, { kind: options.kind ?? 'branch' });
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
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: total })
      .returning();
    const variantId = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand: 5 });
    const placed = await database.db.transaction(async (tx) => {
      const created = await app.get(OrdersService).placeOrder(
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
          ...(options.withPoint !== false && {
            delivery: {
              pickupPointId: point.id,
              snapshot: {
                carrier: 'nova_poshta' as const,
                kind: options.kind ?? 'branch',
                number: '1',
                name: 'Відділення №1',
                shortAddress: 'Київ, вул. Пирогівський шлях, 135',
                city: 'Київ',
                region: 'Київська',
              },
            },
          }),
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Кеди' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: total,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 30 * 60_000) : null,
        },
        tx,
      );
      await app.get(InventoryService).reserve(created.id, [{ variantId, quantity: 1 }], tx);
      if (paymentMethod === 'cod') {
        await app.get(PaymentsService).createCodPayment(created.id, total, tx);
      } else {
        const result = await app
          .get(OrdersService)
          .applyEvent(
            created.id,
            { type: 'payment_succeeded', actor: 'system', amount: total, currency: 'UAH' },
            null,
            tx,
          );
        if (!result.ok) throw new Error('not paid');
      }
      return created;
    });
    if (options.packing !== false) {
      await as(staff, `/admin/orders/${placed.id}/fulfilment`);
    }
    return { id: placed.id, number: placed.number, pointId: point.id };
  }

  function as(who: { session: string }, url: string, payload?: object) {
    return app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${who.session}` },
      ...(payload !== undefined && { payload }),
    });
  }

  const ship = (orderId: string, parcel: object = PARCEL) =>
    as(staff, `/admin/orders/${orderId}/shipment`, parcel);

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  /** The worker's job, around the API's service (the API itself runs no jobs). */
  const job = () => new CreateWaybillJob(app.get(ShipmentsService));

  const waybillCalls = () =>
    sent.filter(
      (call) => call.modelName === 'InternetDocumentGeneral' && call.calledMethod === 'save',
    );
  const deleteCalls = () => sent.filter((call) => call.calledMethod === 'delete');
  const recipientCalls = () => sent.filter((call) => call.modelName === 'CounterpartyGeneral');

  async function shipmentRows(orderId: string) {
    return database.db.select().from(shipments).where(eq(shipments.orderId, orderId));
  }

  it('creates the waybill at once: recipient registered, refs sent, number kept', async () => {
    const placed = await order('card');

    const response = await ship(placed.id);

    expect(response.statusCode).toBe(201);
    expect(adminShipmentSchema.parse(response.json())).toMatchObject({
      status: 'created',
      waybillNumber: expect.stringMatching(/^206\d{11}$/) as string,
      deliveryCost: { amount: 4_500, currency: 'UAH' },
      estimatedDeliveryDate: '2026-12-18',
      weightKg: 1.5,
    });
    expect(recipientCalls()).toHaveLength(1);
    const [point] = await database.db
      .select()
      .from(pickupPoints)
      .where(eq(pickupPoints.id, placed.pointId));
    expect(waybillCalls()[0]?.methodProperties).toMatchObject({
      PayerType: 'Recipient',
      PaymentMethod: 'Cash',
      Cost: '1251',
      Description: `Замовлення №${String(placed.number)}`,
      Recipient: '11111111-1111-1111-1111-111111111111',
      ContactRecipient: '22222222-2222-2222-2222-222222222222',
      RecipientAddress: point?.providerRef,
      RecipientsPhone: '380501234567',
    });
    expect(waybillCalls()[0]?.methodProperties).not.toHaveProperty('AfterpaymentOnGoodsCost');
    const [audit] = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, placed.id), eq(auditLog.action, 'shipment.requested')));
    expect(audit?.actorId).toBe(staff.id);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'shipment.requested'));
    expect(
      events.some((event) => (event.payload as { orderId: string }).orderId === placed.id),
    ).toBe(true);
    // With the waybill row: a COD order's receipt draft is registered from it (#303).
    const created = await database.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.eventType, 'shipment.waybill_created'),
          eq(outboxEvents.aggregateId, adminShipmentSchema.parse(response.json()).id),
        ),
      );
    expect(created.map((event) => event.payload)).toEqual([
      { shipmentId: adminShipmentSchema.parse(response.json()).id, orderId: placed.id },
    ]);
  });

  it('asks payment control for the order total on a COD waybill', async () => {
    const placed = await order('cod');
    await ship(placed.id);
    expect(waybillCalls()[0]?.methodProperties.AfterpaymentOnGoodsCost).toBe('1250.50');
  });

  it('shows the shipment in the staff order view', async () => {
    const placed = await order('card');
    await ship(placed.id);
    const view = await app.inject({
      method: 'GET',
      url: `/admin/orders/${placed.id}`,
      headers: { authorization: `Bearer ${staff.session}` },
    });
    expect(adminOrderSchema.parse(view.json()).shipment).toMatchObject({
      status: 'created',
      waybillNumber: expect.stringMatching(/^206\d{11}$/) as string,
    });
  });

  it('returns the same shipment when repeated, calling Nova Poshta once', async () => {
    const placed = await order('card');
    const first = adminShipmentSchema.parse((await ship(placed.id)).json());

    const repeat = await ship(placed.id);

    expect(repeat.statusCode).toBe(201);
    expect(adminShipmentSchema.parse(repeat.json()).id).toBe(first.id);
    expect(waybillCalls()).toHaveLength(1);
  });

  it('queues the waybill when Nova Poshta is down; the job creates it later', async () => {
    const placed = await order('card');
    answers.CounterpartyGeneral = [HttpResponse.error()];

    const response = await ship(placed.id);

    expect(response.statusCode).toBe(201);
    const queued = adminShipmentSchema.parse(response.json());
    expect(queued.status).toBe('queued');

    await job().handle({
      eventId: randomUUID(),
      type: 'shipment.requested',
      occurredAt: new Date().toISOString(),
      payload: { shipmentId: queued.id, orderId: placed.id },
    } as never);

    const [row] = await shipmentRows(placed.id);
    expect(row?.status).toBe('created');
    expect(row?.waybillNumber).toMatch(/^206\d{11}$/);
  });

  it('registers the recipient once when only the waybill call failed', async () => {
    const placed = await order('card');
    answers.InternetDocumentGeneral = [new HttpResponse('busy', { status: 503 })];

    const queued = adminShipmentSchema.parse((await ship(placed.id)).json());
    expect(queued.status).toBe('queued');
    expect(await app.get(ShipmentsService).process(queued.id)).toBe('created');

    expect(recipientCalls()).toHaveLength(1);
    expect(waybillCalls()).toHaveLength(2);
  });

  it("records a refusal with Nova Poshta's codes, and lets staff try again", async () => {
    const placed = await order('card');
    answers.InternetDocumentGeneral = [refusal('20000300434')];

    const response = await ship(placed.id);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'carrier_refused',
      errorCodes: ['20000300434'],
      shipment: { status: 'failed', errorCodes: ['20000300434'] },
    });
    const retry = await ship(placed.id);
    expect(adminShipmentSchema.parse(retry.json()).status).toBe('created');
    expect((await shipmentRows(placed.id)).map((row) => row.status).sort()).toEqual([
      'created',
      'failed',
    ]);
  });

  it('leaves a shipment another worker has claimed, and takes over a stale claim', async () => {
    const placed = await order('card');
    answers.CounterpartyGeneral = [HttpResponse.error()];
    const queued = adminShipmentSchema.parse((await ship(placed.id)).json());
    const service = app.get(ShipmentsService);
    await database.db
      .update(shipments)
      .set({ status: 'creating', claimedUntil: sql`now() + interval '1 minute'` })
      .where(eq(shipments.id, queued.id));

    expect(await service.process(queued.id)).toBe('busy');
    await expect(
      job().handle({
        eventId: randomUUID(),
        type: 'shipment.requested',
        occurredAt: new Date().toISOString(),
        payload: { shipmentId: queued.id, orderId: placed.id },
      } as never),
    ).rejects.toThrow(/busy/);

    await database.db
      .update(shipments)
      .set({ claimedUntil: sql`now() - interval '1 second'` })
      .where(eq(shipments.id, queued.id));
    expect(await service.process(queued.id)).toBe('created');
  });

  describe('when Nova Poshta may have created the waybill without answering', () => {
    const checkEvents = (shipmentId: string) =>
      database.db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, 'shipment.needs_check'),
            eq(outboxEvents.aggregateId, shipmentId),
          ),
        );

    it.each([
      ['a gateway timeout (504)', () => new HttpResponse('timeout', { status: 504 })],
      ['a dropped connection', () => HttpResponse.error()],
      ['an unreadable answer', () => new HttpResponse('<html>oops</html>', { status: 200 })],
    ])('after %s, marks it for staff and never calls save again', async (_, answer) => {
      const placed = await order('card');
      answers['InternetDocumentGeneral.save'] = [answer()];

      const response = await ship(placed.id);

      expect(response.statusCode).toBe(201);
      const shipment = adminShipmentSchema.parse(response.json());
      expect(shipment).toMatchObject({ status: 'needs_check', waybillNumber: null });
      expect((await checkEvents(shipment.id)).map((event) => event.payload)).toEqual([
        {
          shipmentId: shipment.id,
          orderId: placed.id,
          reason: 'outcome_unknown',
          waybillNumber: null,
        },
      ]);

      // Neither the job, nor the service, nor a repeated request calls save again.
      await job().handle({
        eventId: randomUUID(),
        type: 'shipment.requested',
        occurredAt: new Date().toISOString(),
        payload: { shipmentId: shipment.id, orderId: placed.id },
      } as never);
      expect(await app.get(ShipmentsService).process(shipment.id)).toBe('needs_check');
      const repeat = await ship(placed.id);
      expect(adminShipmentSchema.parse(repeat.json())).toMatchObject({
        id: shipment.id,
        status: 'needs_check',
      });
      expect(waybillCalls()).toHaveLength(1);
    });

    /** Ends the claim on an order's shipment, as three minutes without a result do. */
    const expireClaim = (orderId: string) =>
      database.db
        .update(shipments)
        .set({ claimedUntil: sql`now() - interval '1 second'` })
        .where(eq(shipments.orderId, orderId));

    /** A waybill Nova Poshta created, whose result the shop then failed to save. */
    async function createdButNotSaved(orderId: string): Promise<string> {
      duringWaybill = () => {
        vi.spyOn(app.get(OutboxService), 'write').mockRejectedValueOnce(new Error('no database'));
        return Promise.resolve();
      };
      expect((await ship(orderId)).statusCode).toBe(500);
      const [row] = await shipmentRows(orderId);
      expect(row).toMatchObject({ status: 'creating', waybillNumber: null });
      return row?.id ?? '';
    }

    it('after a failed save, marks it for staff instead of creating a second one (#427 O1)', async () => {
      const placed = await order('card');
      const service = app.get(ShipmentsService);
      const shipmentId = await createdButNotSaved(placed.id);
      expect(await service.process(shipmentId)).toBe('busy');
      expect(await checkEvents(shipmentId)).toEqual([]);

      await expireClaim(placed.id);

      expect(await service.process(shipmentId)).toBe('needs_check');
      expect(await service.process(shipmentId)).toBe('needs_check');
      expect(waybillCalls()).toHaveLength(1);
      expect((await checkEvents(shipmentId)).map((event) => event.payload)).toEqual([
        { shipmentId, orderId: placed.id, reason: 'outcome_unknown', waybillNumber: null },
      ]);
    });

    it('tells staff to check before they delete one whose attempts ran out (#427 O1)', async () => {
      const placed = await order('card');
      const shipmentId = await createdButNotSaved(placed.id);
      await expireClaim(placed.id);

      const first = await remove(placed.id);

      expect(first.statusCode).toBe(409);
      expect(code(first)).toBe('shipment_busy');
      expect((await shipmentRows(placed.id))[0]?.status).toBe('needs_check');
      expect(await checkEvents(shipmentId)).toHaveLength(1);
      expect((await remove(placed.id)).statusCode).toBe(200);
    });

    it('retries as before when Nova Poshta was surely not asked, or refused to answer', async () => {
      const placed = await order('card');
      answers['InternetDocumentGeneral.save'] = [new HttpResponse('busy', { status: 503 })];
      const shipment = adminShipmentSchema.parse((await ship(placed.id)).json());
      // The next attempt dies before its waybill call.
      await database.db
        .update(shipments)
        .set({ status: 'creating', claimedUntil: sql`now() - interval '1 second'` })
        .where(eq(shipments.id, shipment.id));

      expect(await app.get(ShipmentsService).process(shipment.id)).toBe('created');
      expect(await checkEvents(shipment.id)).toEqual([]);
    });

    it('lets staff delete it after checking the cabinet, then request a new one', async () => {
      const placed = await order('card');
      answers['InternetDocumentGeneral.save'] = [new HttpResponse('timeout', { status: 504 })];
      await ship(placed.id);

      const removed = await remove(placed.id);

      expect(removed.statusCode).toBe(200);
      expect(adminShipmentSchema.parse(removed.json()).status).toBe('cancelled');
      expect(deleteCalls()).toEqual([]);
      expect(adminShipmentSchema.parse((await ship(placed.id)).json()).status).toBe('created');
    });

    it('still retries when the request surely never reached Nova Poshta (503)', async () => {
      const placed = await order('card');
      answers['InternetDocumentGeneral.save'] = [new HttpResponse('busy', { status: 503 })];

      const shipment = adminShipmentSchema.parse((await ship(placed.id)).json());

      expect(shipment.status).toBe('queued');
      expect(await checkEvents(shipment.id)).toEqual([]);
    });
  });

  it('never creates a second waybill while the first call is late, and alerts staff to its number', async () => {
    const placed = await order('card');
    const service = app.get(ShipmentsService);
    let takeover: string | undefined;
    // While the first caller waits on Nova Poshta, its claim runs out and the job looks at the row.
    duringWaybill = async () => {
      const [row] = await database.db
        .update(shipments)
        .set({ claimedUntil: sql`now() - interval '1 second'` })
        .where(eq(shipments.orderId, placed.id))
        .returning();
      takeover = await service.process(row?.id ?? '');
    };

    const response = await ship(placed.id);

    expect(takeover).toBe('needs_check');
    expect(waybillCalls()).toHaveLength(1);
    const [row] = await shipmentRows(placed.id);
    // Staff were told to check; the late answer does not change the row under them.
    expect(row).toMatchObject({ status: 'needs_check', waybillNumber: null, claimedUntil: null });
    expect(adminShipmentSchema.parse(response.json()).status).toBe('needs_check');
    const alerts = await database.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.eventType, 'shipment.needs_check'),
          eq(outboxEvents.aggregateId, row?.id ?? ''),
        ),
      )
      .orderBy(asc(outboxEvents.id));
    const event = { shipmentId: row?.id, orderId: placed.id, reason: 'outcome_unknown' };
    expect(alerts.map((alert) => alert.payload)).toEqual([
      { ...event, waybillNumber: null },
      // The second alert names the waybill to look for.
      { ...event, waybillNumber: String(20_600_000_000_000 + waybillCounter) },
    ]);
  });

  it('keeps a stale caller from putting the row back in the queue', async () => {
    const placed = await order('card');
    answers['InternetDocumentGeneral.save'] = [new HttpResponse('busy', { status: 503 })];
    // Another attempt took the row over meanwhile (a later claim of its own).
    duringWaybill = async () => {
      await database.db
        .update(shipments)
        .set({ claimedUntil: sql`now() + interval '5 minutes'` })
        .where(eq(shipments.orderId, placed.id));
    };

    const shipment = adminShipmentSchema.parse((await ship(placed.id)).json());

    expect(shipment.status).toBe('creating');
  });

  it('sends a locker parcel as a seat, within the locker limits', async () => {
    const placed = await order('card', { kind: 'locker' });
    const response = await ship(placed.id, {
      weightKg: 2,
      lengthCm: 60,
      widthCm: 30,
      heightCm: 40,
    });
    expect(response.statusCode).toBe(201);
    expect(waybillCalls()[0]?.methodProperties).toHaveProperty('OptionsSeat');
  });

  it.each([
    [
      'too large',
      { weightKg: 2, lengthCm: 61, widthCm: 30, heightCm: 40 },
      'parcel_too_large_for_locker',
    ],
    [
      'too heavy',
      { weightKg: 20.5, lengthCm: 30, widthCm: 20, heightCm: 10 },
      'parcel_too_large_for_locker',
    ],
  ])(
    'refuses a locker parcel that is %s, before calling Nova Poshta',
    async (_case, parcel, problem) => {
      const placed = await order('card', { kind: 'locker' });
      const response = await ship(placed.id, parcel);
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe(problem);
      expect(sent).toEqual([]);
    },
  );

  it('refuses a locker parcel worth more than 29,000 UAH', async () => {
    const placed = await order('card', { kind: 'locker', total: 2_900_100 });
    const response = await ship(placed.id);
    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('order_too_valuable_for_locker');
  });

  it('refuses an order that is not being packed, or has no pickup point', async () => {
    const paid = await order('card', { packing: false });
    const notPacking = await ship(paid.id);
    expect(notPacking.statusCode).toBe(409);
    expect(code(notPacking)).toBe('order_not_ready_for_shipment');

    const old = await order('cod', { withPoint: false });
    const noPoint = await ship(old.id);
    expect(noPoint.statusCode).toBe(409);
    expect(code(noPoint)).toBe('order_without_pickup_point');
    expect(sent).toEqual([]);
  });

  const remove = (orderId: string, who: { session: string } = staff) =>
    app.inject({
      method: 'DELETE',
      url: `/admin/orders/${orderId}/shipment`,
      headers: { authorization: `Bearer ${who.session}` },
    });

  describe('deleting a waybill (#251)', () => {
    it('deletes a created waybill at Nova Poshta; the order may get a new one', async () => {
      const placed = await order('card');
      const created = adminShipmentSchema.parse((await ship(placed.id)).json());
      const [row] = await shipmentRows(placed.id);

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(200);
      expect(adminShipmentSchema.parse(response.json())).toMatchObject({
        id: created.id,
        status: 'cancelled',
        waybillNumber: created.waybillNumber,
      });
      expect(deleteCalls().map((call) => call.methodProperties)).toEqual([
        { DocumentRefs: row?.waybillRef },
      ]);
      const [audit] = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, placed.id), eq(auditLog.action, 'shipment.cancelled')));
      expect(audit?.changes).toEqual({ shipment: { from: 'created', to: 'cancelled' } });
      // A COD order's receipt draft under this waybill is dropped from it (#303).
      const cancelled = await database.db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, 'shipment.cancelled'),
            eq(outboxEvents.aggregateId, created.id),
          ),
        );
      expect(cancelled.map((event) => event.payload)).toEqual([
        { shipmentId: created.id, orderId: placed.id },
      ]);
      const again = await ship(placed.id);
      expect(adminShipmentSchema.parse(again.json())).toMatchObject({ status: 'created' });
      expect(adminShipmentSchema.parse(again.json()).id).not.toBe(created.id);
    });

    it('treats a waybill Nova Poshta already deleted as deleted', async () => {
      const placed = await order('card');
      await ship(placed.id);
      answers['InternetDocumentGeneral.delete'] = [refusal('20002102170')];
      const response = await remove(placed.id);
      expect(response.statusCode).toBe(200);
      expect(adminShipmentSchema.parse(response.json()).status).toBe('cancelled');
    });

    it('refuses with 409 once Nova Poshta processed the parcel, changing nothing', async () => {
      const placed = await order('card');
      await ship(placed.id);
      answers['InternetDocumentGeneral.delete'] = [refusal('30001302604')];

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'waybill_not_deletable',
        errorCodes: ['30001302604'],
      });
      expect((await shipmentRows(placed.id))[0]?.status).toBe('created');
    });

    it('answers 503 when Nova Poshta does not answer, changing nothing', async () => {
      const placed = await order('card');
      await ship(placed.id);
      answers['InternetDocumentGeneral.delete'] = [HttpResponse.error()];

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(503);
      expect(code(response)).toBe('carrier_unavailable');
      expect((await shipmentRows(placed.id))[0]?.status).toBe('created');
    });

    it('cancels a queued waybill without calling Nova Poshta; the job then does nothing', async () => {
      const placed = await order('card');
      answers.CounterpartyGeneral = [HttpResponse.error()];
      const queued = adminShipmentSchema.parse((await ship(placed.id)).json());
      sent.length = 0;

      const response = await remove(placed.id);

      expect(adminShipmentSchema.parse(response.json()).status).toBe('cancelled');
      expect(deleteCalls()).toEqual([]);
      await job().handle({
        eventId: randomUUID(),
        type: 'shipment.requested',
        occurredAt: new Date().toISOString(),
        payload: { shipmentId: queued.id, orderId: placed.id },
      } as never);
      expect(sent).toEqual([]);
      expect((await shipmentRows(placed.id))[0]?.status).toBe('cancelled');
    });

    it('refuses while the waybill is being created, with 409 shipment_busy', async () => {
      const placed = await order('card');
      answers.CounterpartyGeneral = [HttpResponse.error()];
      const queued = adminShipmentSchema.parse((await ship(placed.id)).json());
      await database.db
        .update(shipments)
        .set({ status: 'creating', claimedUntil: sql`now() + interval '1 minute'` })
        .where(eq(shipments.id, queued.id));

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('shipment_busy');
    });

    it('deletes one whose attempt died before asking for a waybill (#427 O1)', async () => {
      const placed = await order('card');
      answers.CounterpartyGeneral = [HttpResponse.error()];
      const queued = adminShipmentSchema.parse((await ship(placed.id)).json());
      await database.db
        .update(shipments)
        .set({ status: 'creating', claimedUntil: sql`now() - interval '1 second'` })
        .where(eq(shipments.id, queued.id));

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(200);
      expect(adminShipmentSchema.parse(response.json()).status).toBe('cancelled');
      expect(deleteCalls()).toEqual([]);
    });

    /** Puts the order's parcel in `status`, and moves the order on as tracking would have. */
    async function track(orderId: string, status: ShipmentStatus, events: TrackingEvent[]) {
      await database.db.update(shipments).set({ status }).where(eq(shipments.orderId, orderId));
      for (const type of events) {
        const result = await database.db.transaction((tx) =>
          app.get(OrdersService).applyEvent(orderId, { type, actor: 'system' }, null, tx),
        );
        if (!result.ok) throw new Error(`${type} refused`);
      }
    }

    const cancelledEvents = (shipmentId: string) =>
      database.db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, 'shipment.cancelled'),
            eq(outboxEvents.aggregateId, shipmentId),
          ),
        );

    it.each([
      ['in_transit', ['parcel_accepted']],
      ['arrived', ['parcel_accepted']],
      ['returning', ['parcel_accepted']],
      ['delivered', ['parcel_accepted', 'parcel_delivered']],
      ['returned', ['parcel_accepted', 'parcel_returned']],
      ['lost', ['parcel_accepted']],
    ] satisfies [ShipmentStatus, TrackingEvent[]][])(
      'refuses a parcel that is %s with 409, changing nothing (#413)',
      async (status, events) => {
        const placed = await order('cod');
        const created = adminShipmentSchema.parse((await ship(placed.id)).json());
        await track(placed.id, status, events);

        const response = await remove(placed.id);

        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({ code: 'waybill_not_deletable', errorCodes: [] });
        expect(deleteCalls()).toEqual([]);
        expect((await shipmentRows(placed.id))[0]?.status).toBe(status);
        // The event would drop the COD order's receipt draft at Checkbox (#303).
        expect(await cancelledEvents(created.id)).toEqual([]);
      },
    );

    it('lets staff clear a parcel lost before the order shipped, and send another (#413)', async () => {
      const placed = await order('card');
      const created = adminShipmentSchema.parse((await ship(placed.id)).json());
      await track(placed.id, 'lost', []);

      const response = await remove(placed.id);

      expect(response.statusCode).toBe(200);
      expect(adminShipmentSchema.parse(response.json()).status).toBe('cancelled');
      expect(deleteCalls()).toEqual([]);
      expect(await cancelledEvents(created.id)).toHaveLength(1);
      expect(adminShipmentSchema.parse((await ship(placed.id)).json()).status).toBe('created');
    });

    it('answers 404 when the order has no waybill, 403 for a customer', async () => {
      const placed = await order('card');
      expect((await remove(placed.id)).statusCode).toBe(404);
      expect((await remove(placed.id, customer)).statusCode).toBe(403);
    });

    it('stops staff cancelling an order that has a waybill (#251)', async () => {
      const placed = await order('cod');
      await ship(placed.id);
      const cancel = () =>
        as(staff, `/admin/orders/${placed.id}/cancel`, { reason: 'Покупець передумав' });

      const refused = await cancel();
      expect(refused.statusCode).toBe(409);
      expect(code(refused)).toBe('shipment_exists');

      await remove(placed.id);
      expect((await cancel()).statusCode).toBe(200);
    });
  });

  describe('bulk waybills (#251)', () => {
    const bulk = (entries: object[], who: { session: string } = staff) =>
      as(who, '/admin/shipments/bulk', { shipments: entries });

    it('queues waybills for packed orders and reports the others, without calling Nova Poshta', async () => {
      const first = await order('card');
      const second = await order('cod');
      const notPacked = await order('card', { packing: false });
      const tooBig = await order('card', { kind: 'locker' });

      const response = await bulk([
        { orderId: first.id, ...PARCEL },
        { orderId: second.id, ...PARCEL },
        { orderId: notPacked.id, ...PARCEL },
        { orderId: tooBig.id, weightKg: 25, lengthCm: 30, widthCm: 20, heightCm: 10 },
      ]);

      expect(response.statusCode).toBe(200);
      const { results } = bulkShipmentResponseSchema.parse(response.json());
      expect(
        results.map((result) => [result.orderId, result.shipment?.status ?? result.error?.code]),
      ).toEqual([
        [first.id, 'queued'],
        [second.id, 'queued'],
        [notPacked.id, 'order_not_ready_for_shipment'],
        [tooBig.id, 'parcel_too_large_for_locker'],
      ]);
      expect(sent).toEqual([]);
      const events = await database.db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, 'shipment.requested'));
      const queuedOrders = events.map((event) => (event.payload as { orderId: string }).orderId);
      expect(queuedOrders).toEqual(expect.arrayContaining([first.id, second.id]));
      expect(queuedOrders).not.toContain(notPacked.id);

      // The job creates each one.
      for (const result of results.slice(0, 2)) {
        await job().handle({
          eventId: randomUUID(),
          type: 'shipment.requested',
          occurredAt: new Date().toISOString(),
          payload: { shipmentId: result.shipment?.id ?? '', orderId: result.orderId },
        } as never);
      }
      expect((await shipmentRows(first.id))[0]?.status).toBe('created');
      expect((await shipmentRows(second.id))[0]?.status).toBe('created');
    });

    it("returns an order's existing shipment instead of queuing another", async () => {
      const placed = await order('card');
      const created = adminShipmentSchema.parse((await ship(placed.id)).json());
      const { results } = bulkShipmentResponseSchema.parse(
        (await bulk([{ orderId: placed.id, ...PARCEL }])).json(),
      );
      expect(results[0]?.shipment?.id).toBe(created.id);
    });

    it.each([
      ['no orders', []],
      [
        'the same order twice',
        [
          { orderId: '00000000-0000-7000-8000-000000000001', ...PARCEL },
          { orderId: '00000000-0000-7000-8000-000000000001', ...PARCEL },
        ],
      ],
      ['51 orders', Array.from({ length: 51 }, () => ({ orderId: randomUUID(), ...PARCEL }))],
    ])('refuses %s with 400', async (_case, entries) => {
      const response = await bulk(entries);
      expect(response.statusCode).toBe(400);
      validationProblemSchema.parse(response.json());
    });

    it('answers 403 for a customer', async () => {
      expect((await bulk([{ orderId: randomUUID(), ...PARCEL }], customer)).statusCode).toBe(403);
    });
  });

  it('answers 404 for an unknown order, 403 for a customer, 400 for a bad parcel', async () => {
    expect((await ship(randomUUID())).statusCode).toBe(404);
    const forbidden = await as(customer, `/admin/orders/${randomUUID()}/shipment`, PARCEL);
    expect(forbidden.statusCode).toBe(403);
    const bad = await ship(randomUUID(), {
      weightKg: 0.05,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
    });
    expect(bad.statusCode).toBe(400);
    validationProblemSchema.parse(bad.json());
  });
});
