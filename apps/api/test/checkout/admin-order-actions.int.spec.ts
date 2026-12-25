import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ADMIN_ORDER_ACTIONS,
  adminOrderSchema,
  ORDER_STATUSES,
  sessionSchema,
  SHIPMENT_STATUSES,
  SHIPMENT_STATUSES_WITH_WAYBILL,
} from '@shop/contracts';
import type {
  AdminOrder,
  AdminOrderAction,
  OrderStatus,
  PaymentMethod,
  ShipmentStatus,
} from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import type { OrderEvent } from '../../src/orders/order-state-machine.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const NOVA_POSHTA = 'https://novaposhta.test';
const MONOBANK = 'https://monobank.test';
const PASSWORD = 'correct horse battery staple';
const TOTAL = 90_000;
const MINUTE_MS = 60_000;

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/nova-poshta/${name}`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
const RECIPIENT = fixture('counterparty-save.json');
const WAYBILL = fixture('waybill-save.json');

/** Where an order stands: how it got there, and its waybill if any. */
interface Case {
  readonly name: string;
  readonly status: OrderStatus;
  readonly method: PaymentMethod;
  /** Applied in turn after the order is placed. */
  readonly events?: readonly OrderEvent['type'][];
  readonly shipment?: ShipmentStatus;
  /** Tracking gave up on the parcel. */
  readonly untracked?: boolean;
  readonly payingNow?: boolean;
  readonly withoutPoint?: boolean;
  /** Runs what `payments.request_refund` does on `order.refund_pending`. */
  readonly refundRequested?: boolean;
  /** Checkbox refused the sale receipt for good (#433 R3). */
  readonly receiptFailed?: boolean;
  /** The provider refused that refund. */
  readonly refundRefused?: boolean;
  /** LiqPay pays that refund from later payments, for this many days now (#472 T6). */
  readonly refundWaitingDays?: number;
  readonly allowed: readonly AdminOrderAction[];
}

type EventTypes = readonly OrderEvent['type'][];
const PACKED: Record<PaymentMethod, EventTypes> = {
  card: ['payment_succeeded', 'fulfilment_started'],
  cod: ['fulfilment_started'],
};
const SENT: Record<PaymentMethod, EventTypes> = {
  card: [...PACKED.card, 'parcel_accepted'],
  cod: [...PACKED.cod, 'parcel_accepted'],
};

const CASES: readonly Case[] = [
  {
    name: 'unpaid',
    status: 'pending_payment',
    method: 'card',
    allowed: ['change_delivery', 'cancel'],
  },
  {
    name: 'being paid',
    status: 'pending_payment',
    method: 'card',
    payingNow: true,
    allowed: ['change_delivery'],
  },
  {
    name: 'paid',
    status: 'paid',
    method: 'card',
    events: ['payment_succeeded'],
    allowed: ['start_fulfilment', 'change_delivery', 'cancel'],
  },
  {
    name: 'confirmed',
    status: 'confirmed',
    method: 'cod',
    allowed: ['start_fulfilment', 'change_delivery', 'cancel'],
  },
  ...(['card', 'cod'] as const).map((method) => ({
    name: 'being packed',
    status: 'fulfilling' as const,
    method,
    events: PACKED[method],
    allowed: ['change_delivery', 'cancel', 'create_shipment'] as const,
  })),
  {
    name: 'being packed, placed without a pickup point',
    status: 'fulfilling',
    method: 'cod',
    events: PACKED.cod,
    withoutPoint: true,
    allowed: ['change_delivery', 'cancel'],
  },
  ...(['queued', 'needs_check', 'created', 'lost'] as const).map((shipment) => ({
    name: 'being packed',
    status: 'fulfilling' as const,
    method: 'cod' as const,
    events: PACKED.cod,
    shipment,
    allowed: ['delete_shipment'] as const,
  })),
  {
    name: 'being packed',
    status: 'fulfilling',
    method: 'cod',
    events: PACKED.cod,
    shipment: 'creating',
    allowed: [],
  },
  ...(['failed', 'cancelled'] as const).map((shipment) => ({
    name: 'being packed',
    status: 'fulfilling' as const,
    method: 'cod' as const,
    events: PACKED.cod,
    shipment,
    allowed: ['change_delivery', 'cancel', 'create_shipment'] as const,
  })),
  ...(['in_transit', 'arrived', 'returning'] as const).map((shipment) => ({
    name: 'sent',
    status: 'shipped' as const,
    method: 'cod' as const,
    events: SENT.cod,
    shipment,
    allowed: [],
  })),
  ...(['in_transit', 'arrived', 'returning'] as const).map((shipment) => ({
    name: 'sent and no longer tracked',
    status: 'shipped' as const,
    method: 'cod' as const,
    events: SENT.cod,
    shipment,
    untracked: true,
    allowed: ['close_parcel'] as const,
  })),
  ...(['card', 'cod'] as const).map((method) => ({
    name: 'sent',
    status: 'shipped' as const,
    method,
    events: SENT[method],
    shipment: 'lost' as const,
    allowed: ['close_parcel'] as const,
  })),
  {
    name: 'being packed, its waybill unused for 60 days',
    status: 'fulfilling',
    method: 'cod',
    events: PACKED.cod,
    shipment: 'created',
    untracked: true,
    allowed: ['delete_shipment'],
  },
  ...(['card', 'cod'] as const).map((method) => ({
    name: 'collected',
    status: 'delivered' as const,
    method,
    events: [...SENT[method], 'parcel_delivered' as const],
    shipment: 'delivered' as const,
    allowed: ['return'] as const,
  })),
  ...(['card', 'cod'] as const).map((method) => ({
    name: 'past its return period',
    status: 'completed' as const,
    method,
    events: [...SENT[method], 'parcel_delivered' as const, 'return_period_ended' as const],
    shipment: 'delivered' as const,
    allowed: ['late_return'] as const,
  })),
  ...(['card', 'cod'] as const).map((method) => ({
    name: 'past its return period, its receipt refused',
    status: 'completed' as const,
    method,
    events: [...SENT[method], 'parcel_delivered' as const, 'return_period_ended' as const],
    shipment: 'delivered' as const,
    receiptFailed: true,
    allowed: ['late_return', 'record_receipt'] as const,
  })),
  {
    name: 'sent, its receipt draft refused before it is collected',
    status: 'shipped',
    method: 'cod',
    events: SENT.cod,
    shipment: 'in_transit',
    receiptFailed: true,
    allowed: [],
  },
  {
    name: 'taken back late, its bank transfer waiting',
    status: 'completed',
    method: 'cod',
    events: [...SENT.cod, 'parcel_delivered', 'return_period_ended'],
    shipment: 'delivered',
    refundRequested: true,
    allowed: ['record_refund'],
  },
  {
    name: 'taken back late, its card refund refused',
    status: 'completed',
    method: 'card',
    events: [...SENT.card, 'parcel_delivered', 'return_period_ended'],
    shipment: 'delivered',
    refundRequested: true,
    refundRefused: true,
    allowed: ['refund_by_transfer'],
  },
  {
    name: 'sent back, its bank transfer waiting',
    status: 'refund_pending',
    method: 'cod',
    events: [...SENT.cod, 'parcel_delivered', 'return_received'],
    shipment: 'delivered',
    refundRequested: true,
    allowed: ['record_refund'],
  },
  {
    name: 'sent back, refunded through the provider',
    status: 'refund_pending',
    method: 'card',
    events: [...SENT.card, 'parcel_delivered', 'return_received'],
    shipment: 'delivered',
    refundRequested: true,
    allowed: [],
  },
  {
    name: 'sent back, its card refund refused',
    status: 'refund_pending',
    method: 'card',
    events: [...SENT.card, 'parcel_delivered', 'return_received'],
    shipment: 'delivered',
    refundRequested: true,
    refundRefused: true,
    allowed: ['refund_by_transfer'],
  },
  ...([13, 15] as const).map((refundWaitingDays) => ({
    name: `sent back, LiqPay refunding from later payments for ${String(refundWaitingDays)} days`,
    status: 'refund_pending' as const,
    method: 'card' as const,
    events: [...SENT.card, 'parcel_delivered' as const, 'return_received' as const],
    shipment: 'delivered' as const,
    refundRequested: true,
    refundWaitingDays,
    allowed: refundWaitingDays > 14 ? (['record_refund'] as const) : [],
  })),
  {
    name: 'refunded',
    status: 'refunded',
    method: 'card',
    events: ['payment_succeeded', 'cancel_requested', 'refund_completed'],
    allowed: [],
  },
  {
    name: 'cancelled',
    status: 'cancelled',
    method: 'cod',
    events: ['cancel_requested'],
    allowed: [],
  },
  {
    name: 'not collected',
    status: 'returned',
    method: 'cod',
    events: [...SENT.cod, 'parcel_returned'],
    shipment: 'returned',
    allowed: [],
  },
];

describe('staff actions an order allows (real Postgres, fake Nova Poshta) (#415)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let novaPoshta: SetupServer;
  let session: string;
  let waybillCounter = 0;

  const config = () => ({
    ...UNUSED_STORAGE,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: database.url,
    REDIS_URL: 'redis://127.0.0.1:1',
  });

  beforeAll(async () => {
    database = await createTestDatabase();
    novaPoshta = setupServer(
      // monobank still has the money of a refused refund (#472 T1).
      http.get(`${MONOBANK}/api/merchant/invoice/status`, ({ request }) =>
        HttpResponse.json({
          invoiceId: new URL(request.url).searchParams.get('invoiceId'),
          status: 'success',
          amount: TOTAL,
          ccy: 980,
        }),
      ),
      http.get(`${MONOBANK}/api/merchant/pubkey`, () => HttpResponse.json({ key: 'dGVzdA==' })),
      http.post(`${NOVA_POSHTA}/v2.0/json/`, async ({ request }) => {
        const body = (await request.json()) as {
          modelName: string;
          calledMethod: string;
          methodProperties: Record<string, unknown>;
        };
        if (body.modelName === 'CounterpartyGeneral') return HttpResponse.json(RECIPIENT);
        if (body.calledMethod === 'delete') {
          return HttpResponse.json({
            ...WAYBILL,
            data: [{ Ref: body.methodProperties.DocumentRefs }],
          });
        }
        const [row] = WAYBILL.data as Record<string, unknown>[];
        return HttpResponse.json({ ...WAYBILL, data: [{ ...row, IntDocNumber: waybillNumber() }] });
      }),
    );
    novaPoshta.listen({ onUnhandledFrame: 'error' });
    app = await createApp(
      parseConfig({
        ...config(),
        CARD_PAYMENT_PROVIDERS: 'monobank',
        MONOBANK_TOKEN: 'test',
        MONOBANK_API_URL: MONOBANK,
        PUBLIC_API_URL: 'https://api.shop.test',
        STOREFRONT_URL: 'https://shop.test',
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
    const email = `staff-${randomUUID()}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'T',
      lastName: 'T',
      role: 'staff',
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    session = await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  });

  afterAll(async () => {
    novaPoshta.close();
    await app.close();
    await database.stop();
  });

  const waybillNumber = () => {
    waybillCounter += 1;
    return String(20_600_000_000_000 + waybillCounter);
  };

  async function variant(): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Тканини' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Льон' } })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: TOTAL })
      .returning();
    const variantId = row?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand: 5 });
    return variantId;
  }

  /** An order put where `state` says, through the state machine. */
  async function orderIn(state: Case): Promise<string> {
    const variantId = await variant();
    const point = await addPickupPoint(database.db);
    const orderId = await database.db.transaction(async (tx) => {
      const { id } = await app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: state.method,
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          ...(state.withoutPoint !== true && {
            delivery: {
              pickupPointId: point.id,
              snapshot: {
                carrier: 'nova_poshta' as const,
                kind: 'branch' as const,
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
              productName: { uk: 'Льон' },
              sku: 'LEN',
              attributes: {},
              unitPriceAmount: TOTAL,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: state.method === 'card' ? new Date(Date.now() + 30 * MINUTE_MS) : null,
        },
        tx,
      );
      await app.get(InventoryService).reserve(id, [{ variantId, quantity: 1 }], tx);
      if (state.method === 'cod') await app.get(PaymentsService).createCodPayment(id, TOTAL, tx);
      return id;
    });
    if (state.method === 'card') {
      const paid = state.events?.includes('payment_succeeded') === true;
      await database.db.insert(payments).values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status: paid ? 'succeeded' : state.payingNow === true ? 'processing' : 'created',
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 20 * MINUTE_MS),
      });
    }
    for (const type of state.events ?? []) await apply(orderId, type);
    if (state.shipment !== undefined) {
      await addShipment(orderId, point.id, state.shipment, state.untracked);
    }
    if (state.receiptFailed === true) {
      const [payment] = await app.get(PaymentsService).paymentsForOrder(orderId);
      await database.db.insert(fiscalReceipts).values({
        orderId,
        kind: 'sale',
        paymentId: payment?.id ?? '',
        amount: TOTAL,
        status: 'failed',
        failureReason: 'refused',
      });
    }
    if (state.refundRequested === true) await app.get(RefundsService).requestForOrder(orderId);
    if (state.refundRefused === true) {
      await database.db
        .update(refunds)
        .set({ status: 'failed', failureReason: 'refused' })
        .where(eq(refunds.orderId, orderId));
    }
    if (state.refundWaitingDays !== undefined) {
      await database.db
        .update(refunds)
        .set({
          status: 'processing',
          failureReason: 'from_future_income',
          createdAt: new Date(Date.now() - state.refundWaitingDays * 24 * 60 * MINUTE_MS),
        })
        .where(eq(refunds.orderId, orderId));
    }
    return orderId;
  }

  async function apply(orderId: string, type: OrderEvent['type']): Promise<void> {
    const staffOnly = ['fulfilment_started', 'cancel_requested', 'return_received'].includes(type);
    const actor = staffOnly ? 'staff' : 'system';
    const event: OrderEvent =
      type === 'payment_succeeded'
        ? { type, actor, amount: TOTAL, currency: 'UAH' }
        : { type, actor };
    await database.db.transaction(async (tx) => {
      const result = await app.get(OrdersService).applyEvent(orderId, event, null, tx);
      if (!result.ok) throw new Error(`setup: ${type} refused`);
      if (type === 'parcel_delivered') await app.get(PaymentsService).markCodCollected(orderId, tx);
    });
  }

  async function addShipment(
    orderId: string,
    pickupPointId: string,
    status: ShipmentStatus,
    untracked = false,
  ) {
    const hasWaybill = (SHIPMENT_STATUSES_WITH_WAYBILL as readonly string[]).includes(status);
    await database.db.insert(shipments).values({
      orderId,
      pickupPointId,
      carrier: 'nova_poshta',
      status,
      weightGrams: 1000,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      declaredValueAmount: TOTAL,
      ...(untracked && { trackingStoppedAt: new Date() }),
      ...(status === 'creating' && { claimedUntil: new Date(Date.now() + 5 * MINUTE_MS) }),
      ...(hasWaybill && { waybillNumber: waybillNumber(), waybillRef: randomUUID() }),
    });
  }

  async function view(orderId: string, from = app): Promise<AdminOrder> {
    const response = await from.inject({
      method: 'GET',
      url: `/admin/orders/${orderId}`,
      headers: { authorization: `Bearer ${session}` },
    });
    return adminOrderSchema.parse(response.json());
  }

  const ROUTES: Record<
    AdminOrderAction,
    { method: 'POST' | 'PATCH' | 'DELETE'; path: string; payload?: object }
  > = {
    start_fulfilment: { method: 'POST', path: 'fulfilment' },
    change_delivery: { method: 'PATCH', path: 'delivery', payload: { firstName: 'Ольга' } },
    cancel: { method: 'POST', path: 'cancel', payload: { reason: 'Покупець передумав' } },
    close_parcel: { method: 'POST', path: 'shipment/close', payload: { reason: 'Втрачено' } },
    return: { method: 'POST', path: 'return', payload: { reason: 'Не підійшов колір' } },
    late_return: { method: 'POST', path: 'late-return', payload: { reason: 'Прихований брак' } },
    refund_by_transfer: { method: 'POST', path: 'refund/bank-transfer' },
    record_refund: { method: 'POST', path: 'refund/recorded', payload: {} },
    record_receipt: { method: 'POST', path: 'receipt/recorded', payload: {} },
    create_shipment: {
      method: 'POST',
      path: 'shipment',
      payload: { weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 10 },
    },
    delete_shipment: { method: 'DELETE', path: 'shipment' },
  };

  /** What an action can change; a repeat answers 200 too, but changes none of it. */
  const facts = ({ status, shipment, refunds, receipts, customer }: AdminOrder) => ({
    status,
    shipment,
    refunds,
    receipts,
    customer,
  });

  /** Whether calling the action's route really did something. */
  async function works(action: AdminOrderAction, orderId: string): Promise<boolean> {
    const before = facts(await view(orderId));
    const about =
      action === 'record_refund'
        ? { refundId: before.refunds[0]?.id ?? randomUUID() }
        : action === 'record_receipt' && {
            receiptId: before.receipts[0]?.id ?? randomUUID(),
            fiscalCode: randomUUID(),
          };
    const query: Record<string, string> =
      action === 'delete_shipment' ? { shipmentId: before.shipment?.id ?? randomUUID() } : {};
    const { method, path, payload } = ROUTES[action];
    const response = await app.inject({
      method,
      url: `/admin/orders/${orderId}/${path}`,
      headers: { authorization: `Bearer ${session}` },
      query,
      ...(payload !== undefined && { payload: { ...payload, ...about } }),
    });
    expect(response.statusCode, `${action}: ${response.body}`).toBeLessThan(500);
    const changed = JSON.stringify(facts(await view(orderId))) !== JSON.stringify(before);
    if (response.statusCode >= 400) expect(changed, `${action} refused but changed`).toBe(false);
    return changed;
  }

  it('covers every order status and every waybill status', () => {
    expect(new Set(CASES.map((state) => state.status))).toEqual(new Set(ORDER_STATUSES));
    expect(new Set(CASES.flatMap((state) => state.shipment ?? []))).toEqual(
      new Set(SHIPMENT_STATUSES),
    );
  });

  it.each(
    CASES.map(
      (state) =>
        [
          `${state.method} order ${state.name}${state.shipment === undefined ? '' : `, waybill ${state.shipment}`}`,
          state,
        ] as const,
    ),
  )('%s: the list is exactly what the routes accept', async (_name, state) => {
    const listed = await view(await orderIn(state));
    expect(listed.status).toBe(state.status);
    expect(listed.allowedActions).toEqual(state.allowed);

    const accepted: AdminOrderAction[] = [];
    // A fresh order each time: an action that works moves its order on.
    for (const action of ADMIN_ORDER_ACTIONS) {
      if (await works(action, await orderIn(state))) accepted.push(action);
    }
    expect(accepted).toEqual(state.allowed);
  });

  it('comes back updated from an action', async () => {
    const orderId = await orderIn({ name: '', status: 'confirmed', method: 'cod', allowed: [] });
    const response = await app.inject({
      method: 'POST',
      url: `/admin/orders/${orderId}/fulfilment`,
      headers: { authorization: `Bearer ${session}` },
    });
    expect(adminOrderSchema.parse(response.json()).allowedActions).toEqual([
      'change_delivery',
      'cancel',
      'create_shipment',
    ]);
  });

  it('offers no waybill actions that need Nova Poshta when the shop has not set it up', async () => {
    const packed = { name: '', status: 'fulfilling', method: 'cod', events: PACKED.cod } as const;
    const noWaybill = await orderIn({ ...packed, allowed: [] });
    const withWaybill = await orderIn({ ...packed, shipment: 'created', allowed: [] });
    const without = await createApp(parseConfig(config()));
    try {
      await without.init();
      await without.getHttpAdapter().getInstance().ready();
      expect((await view(noWaybill, without)).allowedActions).toEqual([
        'change_delivery',
        'cancel',
      ]);
      expect((await view(withWaybill, without)).allowedActions).toEqual([]);
    } finally {
      await without.close();
    }
  });
});
