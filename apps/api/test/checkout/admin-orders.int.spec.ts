import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminOrderListSchema,
  attentionListSchema,
  adminOrderSchema,
  MAX_STAFF_NOTE_LENGTH,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { PaymentMethod, Role, ShipmentStatus } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { inventoryReservations, stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { encodeCursor } from '../../src/http/cursor.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { OrderEvent } from '../../src/orders/order-state-machine.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { PaymentProviderError } from '../../src/payments/payment-provider.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const TOTAL = 90_000;
const MINUTE_MS = 60_000;

describe('staff orders (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: { id: string; session: string };
  let customer: { id: string; session: string };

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
    staff = await signIn('staff');
    customer = await signIn('customer');
  });

  afterAll(async () => {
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
        firstName: 'Test',
        lastName: role,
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

  async function variant(onHand = 5): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: TOTAL })
      .returning();
    const variantId = row?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand });
    return variantId;
  }

  /** A reserved one-item order, placed the way checkout does. */
  async function place(
    paymentMethod: PaymentMethod,
    options: { phone?: string; email?: string; userId?: string; customerNote?: string } = {},
  ): Promise<{ id: string; number: number; variantId: string }> {
    const variantId = await variant();
    const placed = await database.db.transaction(async (tx) => {
      const order = await app.get(OrdersService).placeOrder(
        {
          userId: options.userId ?? null,
          paymentMethod,
          customer: {
            email: options.email ?? 'olena@example.com',
            phone: options.phone ?? '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: 'Петрівна',
          },
          ...(options.customerNote !== undefined && { customerNote: options.customerNote }),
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
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 30 * MINUTE_MS) : null,
        },
        tx,
      );
      await app.get(InventoryService).reserve(order.id, [{ variantId, quantity: 1 }], tx);
      if (paymentMethod === 'cod') {
        await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
      }
      return order;
    });
    return { id: placed.id, number: placed.number, variantId };
  }

  async function apply(orderId: string, event: OrderEvent): Promise<void> {
    await database.db.transaction(async (tx) => {
      const result = await app.get(OrdersService).applyEvent(orderId, event, null, tx);
      if (!result.ok) throw new Error(`could not apply ${event.type}`);
    });
  }

  const paid: OrderEvent = {
    type: 'payment_succeeded',
    actor: 'system',
    amount: TOTAL,
    currency: 'UAH',
  };

  async function attempt(orderId: string, status: 'created' | 'processing') {
    await database.db.insert(payments).values({
      orderId,
      method: 'card',
      provider: 'monobank',
      providerRef: `inv-${randomUUID()}`,
      status,
      amount: TOTAL,
      currency: 'UAH',
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 20 * MINUTE_MS),
    });
  }

  function as(
    who: { session: string } | undefined,
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
  ) {
    const headers = who === undefined ? {} : { authorization: `Bearer ${who.session}` };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function reserved(variantId: string): Promise<number> {
    const rows = await database.db
      .select()
      .from(inventoryReservations)
      .where(
        and(
          eq(inventoryReservations.variantId, variantId),
          eq(inventoryReservations.status, 'active'),
        ),
      );
    return rows.length;
  }

  describe('access', () => {
    it.each([
      ['GET', '/admin/orders'],
      ['GET', `/admin/orders/${randomUUID()}`],
      ['POST', `/admin/orders/${randomUUID()}/fulfilment`],
      ['POST', `/admin/orders/${randomUUID()}/cancel`],
      ['POST', `/admin/orders/${randomUUID()}/return`],
      ['POST', `/admin/orders/${randomUUID()}/late-return`],
      ['POST', `/admin/orders/${randomUUID()}/shipment/close`],
      ['POST', `/admin/orders/${randomUUID()}/refund/recorded`],
      ['POST', `/admin/orders/${randomUUID()}/receipt/recorded`],
    ] as const)('%s %s: 401 without a session, 403 for a customer', async (method, url) => {
      const payload = /[/-](cancel|return|close)$/.test(url) ? { reason: 'Тест' } : {};
      expect((await as(undefined, method, url, payload)).statusCode).toBe(401);
      const forbidden = await as(customer, method, url, payload);
      expect(forbidden.statusCode).toBe(403);
      expect(code(forbidden)).toBe('forbidden');
    });
  });

  describe('GET /admin/orders', () => {
    it('skips no order placed in the same millisecond as the last of a page (#470 S17)', async () => {
      const phone = '+380671112299';
      const placed = [];
      for (const micros of ['456', '455', '100']) {
        const { id } = await place('card', { phone });
        await database.db
          .update(orders)
          .set({ createdAt: sql.raw(`'2026-12-01T10:00:00.123${micros}Z'::timestamptz`) })
          .where(eq(orders.id, id));
        placed.push(id);
      }

      const seen: string[] = [];
      let next = '';
      do {
        const response = await as(staff, 'GET', `/admin/orders?q=0671112299&limit=1${next}`);
        const page = adminOrderListSchema.parse(response.json());
        seen.push(...page.items.map((item) => item.id));
        next = page.nextCursor === null ? '' : `&cursor=${page.nextCursor}`;
      } while (next !== '');

      expect(seen).toEqual(placed);
    });

    it('lists orders newest first, with the customer and city, page by page', async () => {
      const first = await place('card', { phone: '+380671112233' });
      const second = await place('cod', { phone: '+380671112233' });
      const third = await place('card', { phone: '+380671112233' });

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '' : `&cursor=${cursor}`;
        const response = await as(staff, 'GET', `/admin/orders?q=0671112233&limit=2${query}`);
        expect(response.statusCode).toBe(200);
        const page = adminOrderListSchema.parse(response.json());
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor !== null);

      expect(seen).toEqual([third.id, second.id, first.id]);
      const list = adminOrderListSchema.parse(
        (await as(staff, 'GET', '/admin/orders?q=0671112233&limit=1')).json(),
      );
      expect(list.items[0]).toMatchObject({
        number: third.number,
        status: 'pending_payment',
        paymentMethod: 'card',
        total: { amount: TOTAL, currency: 'UAH' },
        itemCount: 1,
        customer: { lastName: 'Коваль', firstName: 'Олена', phone: '+380671112233' },
        city: null,
      });
    });

    it('marks orders with a note from the customer, and shows it in the order (#705)', async () => {
      const phone = '+380671112244';
      const plain = await place('cod', { phone });
      const noted = await place('cod', { phone, customerNote: 'Одним шматком' });

      const list = adminOrderListSchema.parse(
        (await as(staff, 'GET', '/admin/orders?q=0671112244')).json(),
      );
      expect(list.items.map((item) => [item.id, item.hasCustomerNote])).toEqual([
        [noted.id, true],
        [plain.id, false],
      ]);
      const seen = await as(staff, 'GET', `/admin/orders/${noted.id}`);
      expect(adminOrderSchema.parse(seen.json()).customerNote).toBe('Одним шматком');
    });

    describe('notes between staff (#705)', () => {
      const TEXT = 'Телефонували, не відповідає.\nСпробуємо завтра';
      const send = (who: { session: string }, orderId: string, text = TEXT) =>
        as(who, 'POST', `/admin/orders/${orderId}/notes`, { text });
      const erase = (who: { session: string }, orderId: string, noteId: string) =>
        app.inject({
          method: 'DELETE',
          url: `/admin/orders/${orderId}/notes/${noteId}`,
          headers: { authorization: `Bearer ${who.session}` },
        });
      const notesOf = (response: { json: () => unknown }) =>
        adminOrderSchema.parse(response.json()).staffNotes;

      it('shows them to colleagues, newest first, and marks the order in the list', async () => {
        const phone = '+380671112255';
        const order = await place('cod', { phone });
        const colleague = await signIn('staff');
        const marked = async () => {
          const list = await as(staff, 'GET', '/admin/orders?q=0671112255');
          return adminOrderListSchema.parse(list.json()).items.map((item) => item.hasStaffNote);
        };
        expect(await marked()).toEqual([false]);

        expect((await send(staff, order.id)).statusCode).toBe(201);
        const second = await send(colleague, order.id, 'Додзвонилися');

        expect(notesOf(second)).toMatchObject([
          {
            text: 'Додзвонилися',
            authorId: colleague.id,
            authorName: 'staff Test',
            deletedAt: null,
          },
          { text: TEXT, authorId: staff.id },
        ]);
        expect(await marked()).toEqual([true]);
      });

      it('lets only the author delete one, and keeps no text of it anywhere', async () => {
        const phone = '+380671112266';
        const order = await place('cod', { phone });
        const other = await place('cod');
        const noteId = notesOf(await send(staff, order.id))[0]?.id ?? '';
        const colleague = await signIn('admin');

        const refused = await erase(colleague, order.id, noteId);
        expect(refused.statusCode).toBe(403);
        expect(problemDetailsSchema.parse(refused.json()).code).toBe('staff_note_not_yours');
        expect((await erase(staff, other.id, noteId)).statusCode).toBe(404);

        const erased = await erase(staff, order.id, noteId);
        expect(erased.statusCode).toBe(200);
        const [left] = notesOf(erased);
        expect(left).toMatchObject({ id: noteId, text: null, authorId: staff.id });
        expect(left?.deletedAt).not.toBeNull();
        // Again: the same, with the first time kept.
        expect(notesOf(await erase(staff, order.id, noteId))).toEqual([left]);

        const list = await as(staff, 'GET', '/admin/orders?q=0671112266');
        expect(adminOrderListSchema.parse(list.json()).items[0]?.hasStaffNote).toBe(false);
        const audit = await database.db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.entityId, order.id), eq(auditLog.actorId, staff.id)));
        expect(audit.map((row) => row.action).sort()).toEqual([
          'order.staff_note_added',
          'order.staff_note_deleted',
        ]);
        expect(JSON.stringify(audit)).not.toContain('Телефонували');
      });

      it('is staff-only, and the customer never gets a word of it', async () => {
        const order = await place('cod', { userId: customer.id });
        const noteId = notesOf(await send(staff, order.id))[0]?.id ?? '';

        expect((await send(customer, order.id)).statusCode).toBe(403);
        expect((await erase(customer, order.id, noteId)).statusCode).toBe(403);
        for (const url of ['/me/orders', `/me/orders/${order.id}`]) {
          const seen = await as(customer, 'GET', url);
          expect(seen.statusCode).toBe(200);
          expect(seen.body).toContain(order.id);
          expect(seen.body).not.toMatch(/Телефонували|staffNote/i);
        }
      });

      it('answers 404 for no such order, and 400 for no text or too much', async () => {
        const order = await place('cod');
        expect((await send(staff, randomUUID())).statusCode).toBe(404);
        for (const text of [' ', 'а'.repeat(MAX_STAFF_NOTE_LENGTH + 1)]) {
          expect((await send(staff, order.id, text)).statusCode).toBe(400);
        }
      });
    });

    it('filters by status, payment method and time', async () => {
      const phone = '+380931234567';
      const card = await place('card', { phone });
      const cod = await place('cod', { phone });
      const ids = async (query: string) =>
        adminOrderListSchema
          .parse((await as(staff, 'GET', `/admin/orders?q=${phone.slice(1)}${query}`)).json())
          .items.map((item) => item.id);

      expect(await ids('&status=confirmed')).toEqual([cod.id]);
      expect(await ids('&status=confirmed,pending_payment')).toEqual([cod.id, card.id]);
      expect(await ids('&paymentMethod=card')).toEqual([card.id]);
      const future = new Date(Date.now() + 60_000).toISOString();
      expect(await ids(`&placedFrom=${encodeURIComponent(future)}`)).toEqual([]);
      expect(await ids(`&placedTo=${encodeURIComponent(future)}`)).toEqual([cod.id, card.id]);
    });

    it('finds an order by number, by phone in any spelling, and by email in any case', async () => {
      const order = await place('card', { phone: '+380661234567', email: 'find.me@example.com' });
      const found = async (q: string) =>
        adminOrderListSchema
          .parse((await as(staff, 'GET', `/admin/orders?q=${encodeURIComponent(q)}`)).json())
          .items.map((item) => item.id);

      expect(await found(String(order.number))).toEqual([order.id]);
      expect(await found(`№${String(order.number)}`)).toEqual([order.id]);
      for (const phone of ['066 123 45 67', '+38 (066) 123-45-67', '380661234567']) {
        expect(await found(phone)).toEqual([order.id]);
      }
      expect(await found('Find.Me@Example.com')).toEqual([order.id]);
      expect(await found('nothing like an order')).toEqual([]);
    });

    it("narrows to one account's own orders (#482)", async () => {
      const buyer = await signIn('customer');
      const other = await signIn('customer');
      const phone = '+380661234599';
      const first = await place('cod', { phone, userId: buyer.id });
      const second = await place('card', { phone, userId: buyer.id });
      await place('cod', { phone, userId: other.id });
      await place('cod', { phone });
      const response = await as(staff, 'GET', `/admin/orders?userId=${buyer.id}`);
      const { items } = adminOrderListSchema.parse(response.json());
      expect(items.map((item) => item.id)).toEqual([second.id, first.id]);
      expect((await as(staff, 'GET', '/admin/orders?userId=me')).statusCode).toBe(400);
    });

    it('sorts orders by where their waybill stands (#438)', async () => {
      const phone = '+380501112299';
      const point = await addPickupPoint(database.db);
      let waybillNumber = 20_450_000_000_000;
      const packing = async (...waybills: ShipmentStatus[]) => {
        const { id } = await place('cod', { phone });
        await apply(id, { type: 'fulfilment_started', actor: 'staff' });
        for (const [index, status] of waybills.entries()) {
          const hasWaybill = !['queued', 'needs_check', 'failed'].includes(status);
          await database.db.insert(shipments).values({
            orderId: id,
            pickupPointId: point.id,
            carrier: 'nova_poshta',
            status,
            waybillNumber: hasWaybill ? String((waybillNumber += 1)) : null,
            weightGrams: 500,
            lengthCm: 30,
            widthCm: 20,
            heightCm: 10,
            declaredValueAmount: TOTAL,
            createdAt: new Date(Date.now() + index * 1000),
          });
        }
        return id;
      };
      const shipped = async (status: ShipmentStatus) => {
        const id = await packing(status);
        await apply(id, { type: 'parcel_accepted', actor: 'system' });
        return id;
      };
      const waiting = await place('cod', { phone });
      const [fresh, deleted] = [await packing(), await packing('cancelled')];
      const [queued, retried] = [await packing('queued'), await packing('failed', 'created')];
      const [failed, unsure] = [await packing('failed'), await packing('needs_check')];
      const [lost, moving] = [await shipped('lost'), await shipped('in_transit')];
      const [arrived, returning] = [await shipped('arrived'), await shipped('returning')];

      const found = async (waybill: string) =>
        adminOrderListSchema.parse(
          (await as(staff, 'GET', `/admin/orders?q=0501112299&waybill=${waybill}`)).json(),
        ).items;
      const ids = async (waybill: string) => (await found(waybill)).map((item) => item.id);

      expect(await ids('none')).toEqual([deleted, fresh]);
      expect(await ids('ready')).toEqual([retried, queued]);
      expect(await ids('attention')).toEqual([lost, unsure, failed]);
      expect(await ids('moving')).toEqual([returning, arrived, moving]);

      // The latest waybill, not an earlier one, and none for an order nobody packed yet.
      expect((await found('ready'))[0]?.shipment).toMatchObject({
        status: 'created',
        waybillNumber: expect.stringMatching(/^2045/) as string,
        carrierStatus: null,
      });
      const all = adminOrderListSchema.parse(
        (await as(staff, 'GET', '/admin/orders?q=0501112299')).json(),
      );
      expect(all.items).toHaveLength(11);
      expect(all.items.find((item) => item.id === waiting.id)?.shipment).toBeNull();
    });

    it('pages through a waybill filter without repeating or losing an order', async () => {
      const phone = '+380501112288';
      const packed: string[] = [];
      for (let count = 0; count < 3; count += 1) {
        const { id } = await place('cod', { phone });
        await apply(id, { type: 'fulfilment_started', actor: 'staff' });
        packed.unshift(id);
      }
      const page = async (cursor = '') =>
        adminOrderListSchema.parse(
          (
            await as(staff, 'GET', `/admin/orders?q=0501112288&waybill=none&limit=2${cursor}`)
          ).json(),
        );
      const first = await page();
      const second = await page(`&cursor=${first.nextCursor ?? ''}`);
      expect([...first.items, ...second.items].map((item) => item.id)).toEqual(packed);
      expect(second.nextCursor).toBeNull();
    });

    it.each([
      ['an unknown waybill filter', 'waybill=printed'],
      ['an unknown status', 'status=lost'],
      ['an empty status list', 'status=,'],
      ['a bad date', 'placedFrom=yesterday'],
      ['a date in the year 0000 (#581)', 'placedFrom=0000-06-01T00:00:00Z'],
      ['an unknown parameter', 'sort=number'],
      [
        'a made-up cursor from the year 0000 (#581)',
        `cursor=${encodeCursor({ placedAt: '0000-01-01T00:00:00Z', id: randomUUID() })}`,
      ],
    ])('refuses %s with 400', async (_case, query) => {
      const response = await as(staff, 'GET', `/admin/orders?${query}`);
      expect(response.statusCode).toBe(400);
      validationProblemSchema.parse(response.json());
    });
  });

  describe('GET /admin/orders/{id}', () => {
    it('lists its fiscal receipts, issued or failed (#261)', async () => {
      const order = await place('card');
      const [payment] = await database.db
        .insert(payments)
        .values({
          orderId: order.id,
          method: 'card',
          provider: 'monobank',
          providerRef: `inv-${randomUUID()}`,
          status: 'succeeded',
          amount: TOTAL,
          currency: 'UAH',
          idempotencyKey: randomUUID(),
          expiresAt: new Date(Date.now() + 20 * MINUTE_MS),
        })
        .returning();
      const issuedAt = new Date('2026-12-16T08:00:00Z');
      await database.db.insert(fiscalReceipts).values({
        orderId: order.id,
        kind: 'sale',
        paymentId: payment?.id ?? '',
        amount: TOTAL,
        status: 'issued',
        fiscalCode: 'FC-123',
        taxUrl: 'https://cabinet.tax.gov.ua/cashregs/check?id=FC-123',
        issuedAt,
      });
      const [refund] = await database.db
        .insert(refunds)
        .values({
          paymentId: payment?.id ?? '',
          orderId: order.id,
          reason: 'manual',
          method: 'provider',
          status: 'succeeded',
          amount: TOTAL,
          currency: 'UAH',
        })
        .returning();
      await database.db.insert(fiscalReceipts).values({
        orderId: order.id,
        kind: 'return',
        refundId: refund?.id ?? '',
        amount: TOTAL,
        status: 'failed',
        failureReason: 'receipt.unknown',
      });

      const detail = adminOrderSchema.parse(
        (await as(staff, 'GET', `/admin/orders/${order.id}`)).json(),
      );

      expect(detail.receipts).toEqual([
        expect.objectContaining({
          kind: 'sale',
          status: 'issued',
          amount: { amount: TOTAL, currency: 'UAH' },
          paymentId: payment?.id,
          refundId: null,
          fiscalCode: 'FC-123',
          taxUrl: 'https://cabinet.tax.gov.ua/cashregs/check?id=FC-123',
          issuedAt: issuedAt.toISOString(),
          failureReason: null,
        }),
        expect.objectContaining({
          kind: 'return',
          status: 'failed',
          paymentId: null,
          refundId: refund?.id,
          fiscalCode: null,
          issuedAt: null,
          failureReason: 'receipt.unknown',
        }),
      ]);
    });

    it('shows the customer, payments and who did what', async () => {
      const order = await place('card');
      await attempt(order.id, 'created');

      const response = await as(staff, 'GET', `/admin/orders/${order.id}`);

      expect(response.statusCode).toBe(200);
      const detail = adminOrderSchema.parse(response.json());
      expect(detail.customer).toEqual({
        lastName: 'Коваль',
        firstName: 'Олена',
        paternalName: 'Петрівна',
        email: 'olena@example.com',
        phone: '+380501234567',
        userId: null,
      });
      expect(detail.payments).toEqual([
        expect.objectContaining({
          method: 'card',
          provider: 'monobank',
          status: 'created',
          amount: { amount: TOTAL, currency: 'UAH' },
          providerRef: expect.stringMatching(/^inv-/) as string,
        }),
      ]);
      expect(detail.timeline).toEqual([
        expect.objectContaining({
          status: 'pending_payment',
          event: 'order_placed',
          actorType: 'customer',
          note: null,
        }),
      ]);
    });

    it('names the staff member behind each step, and nobody else (#420)', async () => {
      const order = await place('card', { userId: customer.id });
      await apply(order.id, paid);
      await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      const colleague = await signIn('staff');
      const detail = adminOrderSchema.parse(
        (await as(colleague, 'GET', `/admin/orders/${order.id}`)).json(),
      );

      expect(detail.timeline).toMatchObject([
        { event: 'order_placed', actorType: 'customer', actorId: customer.id, actorName: null },
        { event: 'payment_succeeded', actorType: 'system', actorId: null, actorName: null },
        {
          event: 'fulfilment_started',
          actorType: 'staff',
          actorId: staff.id,
          actorName: 'staff Test',
        },
      ]);
    });

    it('never tells the customer who worked on their order (#420)', async () => {
      const order = await place('cod', { userId: customer.id });
      await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      const response = await as(customer, 'GET', `/me/orders/${order.id}`);

      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('actor');
      expect(response.body).not.toContain('staff Test');
    });

    it('answers 404 for an unknown order', async () => {
      const response = await as(staff, 'GET', `/admin/orders/${randomUUID()}`);
      expect(response.statusCode).toBe(404);
      expect(code(response)).toBe('not_found');
    });
  });

  describe('POST /admin/orders/{id}/fulfilment', () => {
    it.each(['card', 'cod'] as const)(
      'starts packing a %s order, recording who did it',
      async (method) => {
        const order = await place(method);
        if (method === 'card') await apply(order.id, paid);

        const response = await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

        expect(response.statusCode).toBe(200);
        const detail = adminOrderSchema.parse(response.json());
        expect(detail.status).toBe('fulfilling');
        expect(detail.timeline.at(-1)).toMatchObject({
          status: 'fulfilling',
          event: 'fulfilment_started',
          actorType: 'staff',
          actorId: staff.id,
        });
        const [audit] = await database.db
          .select()
          .from(auditLog)
          .where(
            and(eq(auditLog.entityId, order.id), eq(auditLog.action, 'order.fulfilment_started')),
          );
        expect(audit).toMatchObject({
          actorId: staff.id,
          entityType: 'order',
          changes: { status: { from: method === 'card' ? 'paid' : 'confirmed', to: 'fulfilling' } },
        });
      },
    );

    it('changes nothing when repeated', async () => {
      const order = await place('cod');
      await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      const repeat = await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      expect(repeat.statusCode).toBe(200);
      expect(adminOrderSchema.parse(repeat.json()).timeline).toHaveLength(2);
    });

    it('refuses an unpaid card order with 409 order_not_fulfillable', async () => {
      const order = await place('card');
      const response = await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_fulfillable');
    });

    it('answers 404 for an unknown order', async () => {
      const response = await as(staff, 'POST', `/admin/orders/${randomUUID()}/fulfilment`);
      expect(response.statusCode).toBe(404);
    });
  });

  describe('POST /admin/orders/{id}/cancel', () => {
    const reason = 'Покупець передумав по телефону';

    it('cancels an unpaid card order: stock released, attempt retired, reason kept', async () => {
      const order = await place('card');
      await attempt(order.id, 'created');

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      expect(response.statusCode).toBe(200);
      const detail = adminOrderSchema.parse(response.json());
      expect(detail.status).toBe('cancelled');
      expect(detail.timeline.at(-1)).toMatchObject({
        status: 'cancelled',
        actorType: 'staff',
        actorId: staff.id,
        note: reason,
      });
      expect(detail.payments[0]).toMatchObject({
        status: 'failed',
        failureReason: 'order_cancelled',
      });
      expect(await reserved(order.variantId)).toBe(0);
      const [audit] = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, order.id), eq(auditLog.action, 'order.cancelled')));
      expect(audit?.changes).toEqual({
        status: { from: 'pending_payment', to: 'cancelled' },
        reason: { from: null, to: reason },
      });
    });

    it.each([
      ['a confirmed COD order', false],
      ['a COD order being packed', true],
    ])('cancels %s', async (_case, packing) => {
      const order = await place('cod');
      if (packing) await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      expect(response.statusCode).toBe(200);
      expect(adminOrderSchema.parse(response.json()).status).toBe('cancelled');
      expect(await reserved(order.variantId)).toBe(0);
    });

    it.each([
      ['a paid order', false],
      ['a card order being packed', true],
    ])('cancels %s into refund_pending, releasing its stock (#255)', async (_case, packing) => {
      const order = await place('card');
      await apply(order.id, paid);
      if (packing) await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      expect(response.statusCode).toBe(200);
      expect(adminOrderSchema.parse(response.json()).status).toBe('refund_pending');
      expect(await reserved(order.variantId)).toBe(0);
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, order.id));
      expect(events.map((event) => event.type)).toContain('order.refund_pending');
      const audits = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, order.id), eq(auditLog.action, 'order.cancelled')));
      expect(audits).toHaveLength(1);
      // A repeat is the same outcome.
      const repeat = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });
      expect(repeat.statusCode).toBe(200);
      expect(adminOrderSchema.parse(repeat.json()).status).toBe('refund_pending');
    });

    it('refuses an order on its way with 409 order_not_cancellable', async () => {
      const order = await place('cod');
      await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);
      await apply(order.id, { type: 'parcel_accepted', actor: 'system' });

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_cancellable');
    });

    it('refuses while the customer is paying, with 409 payment_in_progress', async () => {
      const order = await place('card');
      await attempt(order.id, 'processing');

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_in_progress');
      expect(await reserved(order.variantId)).toBe(1);
    });

    it('changes nothing when repeated', async () => {
      const order = await place('cod');
      await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });

      const repeat = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, {
        reason: 'Ще раз',
      });

      expect(repeat.statusCode).toBe(200);
      expect(adminOrderSchema.parse(repeat.json()).timeline.at(-1)?.note).toBe(reason);
    });

    it('cancels into a refund when the payment lands while the cancel waits', async () => {
      const order = await place('card');
      const held = gate();
      const holding = database.db.transaction(async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
        await held.opened;
        const result = await app.get(OrdersService).applyEvent(order.id, paid, null, tx);
        if (!result.ok) throw new Error('payment not applied');
      });
      const cancelling = as(staff, 'POST', `/admin/orders/${order.id}/cancel`, { reason });
      await waitForLockWaiters(database.db);
      held.open();
      await holding;
      const response = await cancelling;

      expect(response.statusCode).toBe(200);
      const [row] = await database.db.select().from(orders).where(eq(orders.id, order.id));
      expect(row?.status).toBe('refund_pending');
      expect(await reserved(order.variantId)).toBe(0);
    });

    it.each([
      ['no reason', {}],
      ['a reason under 3 characters', { reason: 'ok' }],
      ['a reason over 500 characters', { reason: 'я'.repeat(501) }],
    ])('refuses %s with 400', async (_case, payload) => {
      const order = await place('cod');
      const response = await as(staff, 'POST', `/admin/orders/${order.id}/cancel`, payload);
      expect(response.statusCode).toBe(400);
      validationProblemSchema.parse(response.json());
    });
  });

  /** A delivered order: shipped, collected (a COD payment collected too, #253). */
  async function delivered(paymentMethod: PaymentMethod, options: { userId?: string } = {}) {
    const order = await place(paymentMethod, options);
    if (paymentMethod === 'card') {
      await database.db.insert(payments).values({
        orderId: order.id,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status: 'succeeded',
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 20 * MINUTE_MS),
      });
      await apply(order.id, paid);
    }
    await as(staff, 'POST', `/admin/orders/${order.id}/fulfilment`);
    await apply(order.id, { type: 'parcel_accepted', actor: 'system' });
    await database.db.transaction(async (tx) => {
      const result = await app
        .get(OrdersService)
        .applyEvent(order.id, { type: 'parcel_delivered', actor: 'system' }, null, tx);
      if (!result.ok) throw new Error('setup: not delivered');
      if (paymentMethod === 'cod') await app.get(PaymentsService).markCodCollected(order.id, tx);
    });
    return order;
  }

  const returnReason = 'Не підійшов розмір';

  describe('POST /admin/orders/{id}/return (#257)', () => {
    it.each(['card', 'cod'] as const)(
      'takes back a delivered %s order into refund_pending, with the reason and an audit entry',
      async (method) => {
        const order = await delivered(method);

        const response = await as(staff, 'POST', `/admin/orders/${order.id}/return`, {
          reason: returnReason,
        });

        expect(response.statusCode).toBe(200);
        const body = adminOrderSchema.parse(response.json());
        expect(body.status).toBe('refund_pending');
        expect(body.timeline.at(-1)).toMatchObject({
          event: 'return_received',
          actorType: 'staff',
          actorId: staff.id,
          note: returnReason,
        });
        const events = await database.db
          .select({ type: outboxEvents.eventType })
          .from(outboxEvents)
          .where(eq(outboxEvents.aggregateId, order.id));
        expect(events.map((event) => event.type)).toContain('order.refund_pending');
        const audits = await database.db
          .select()
          .from(auditLog)
          .where(
            and(eq(auditLog.entityId, order.id), eq(auditLog.action, 'order.return_received')),
          );
        expect(audits).toMatchObject([{ actorId: staff.id }]);

        // A repeat changes nothing.
        const repeat = await as(staff, 'POST', `/admin/orders/${order.id}/return`, {
          reason: 'Ще раз',
        });
        expect(repeat.statusCode).toBe(200);
        expect(adminOrderSchema.parse(repeat.json()).timeline.at(-1)?.note).toBe(returnReason);
      },
    );

    it('refuses once the return period has ended, with 409 return_period_ended', async () => {
      const order = await delivered('card');
      await apply(order.id, { type: 'return_period_ended', actor: 'system' });

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/return`, {
        reason: returnReason,
      });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('return_period_ended');
    });

    it('refuses an order not delivered, or one cancelled into a refund, with 409 order_not_returnable', async () => {
      const shippedOrder = await place('cod');
      await as(staff, 'POST', `/admin/orders/${shippedOrder.id}/fulfilment`);
      await apply(shippedOrder.id, { type: 'parcel_accepted', actor: 'system' });
      const cancelled = await place('card');
      await apply(cancelled.id, paid);
      await as(staff, 'POST', `/admin/orders/${cancelled.id}/cancel`, {
        reason: 'Клієнт передумав',
      });

      for (const order of [shippedOrder, cancelled]) {
        const response = await as(staff, 'POST', `/admin/orders/${order.id}/return`, {
          reason: returnReason,
        });
        expect(response.statusCode).toBe(409);
        expect(code(response)).toBe('order_not_returnable');
      }
    });

    it('is staff-only: a customer cannot take back even their own order (403, nothing changes)', async () => {
      const order = await delivered('card', { userId: customer.id });

      for (const [method, url, payload] of [
        ['GET', `/admin/orders/${order.id}`, undefined],
        ['POST', `/admin/orders/${order.id}/return`, { reason: returnReason }],
      ] as const) {
        const response = await as(customer, method, url, payload);
        expect(response.statusCode, `${method} ${url}`).toBe(403);
        expect(code(response)).toBe('forbidden');
      }

      const [row] = await database.db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, order.id));
      expect(row?.status).toBe('delivered');
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, order.id));
      expect(events.map((event) => event.type)).not.toContain('order.refund_pending');
      expect(
        await database.db
          .select()
          .from(auditLog)
          .where(
            and(eq(auditLog.entityId, order.id), eq(auditLog.action, 'order.return_received')),
          ),
      ).toEqual([]);
    });

    it('answers 404 for no such order, 400 without a reason', async () => {
      const missing = await as(staff, 'POST', `/admin/orders/${randomUUID()}/return`, {
        reason: returnReason,
      });
      expect(missing.statusCode).toBe(404);
      const order = await delivered('card');
      const invalid = await as(staff, 'POST', `/admin/orders/${order.id}/return`, { reason: 'ok' });
      expect(invalid.statusCode).toBe(400);
      validationProblemSchema.parse(invalid.json());
    });
  });

  describe('POST /admin/orders/{id}/shipment/close (#433 R2)', () => {
    const reason = 'Нова пошта підтвердила втрату';
    let waybillNumber = 20_460_000_000_000;

    /** An order whose parcel left the shop, and stands as given. */
    async function sent(
      method: PaymentMethod,
      parcel: { status: ShipmentStatus; trackingStoppedAt?: Date },
      options: { userId?: string } = {},
    ) {
      const order = await place(method, options);
      if (method === 'card') await apply(order.id, paid);
      await apply(order.id, { type: 'fulfilment_started', actor: 'staff' });
      await database.db.transaction((tx) => app.get(InventoryService).consume(order.id, tx));
      await apply(order.id, { type: 'parcel_accepted', actor: 'system' });
      const point = await addPickupPoint(database.db);
      const [row] = await database.db
        .insert(shipments)
        .values({
          orderId: order.id,
          pickupPointId: point.id,
          carrier: 'nova_poshta',
          waybillNumber: String((waybillNumber += 1)),
          weightGrams: 500,
          lengthCm: 30,
          widthCm: 20,
          heightCm: 10,
          declaredValueAmount: TOTAL,
          ...parcel,
        })
        .returning({ id: shipments.id });
      return { ...order, shipmentId: row?.id ?? '' };
    }
    const lost = { status: 'lost' } as const;
    const close = (orderId: string, who = staff, why = reason) =>
      as(who, 'POST', `/admin/orders/${orderId}/shipment/close`, { reason: why });

    /** Events that move money, stock or receipts, and the audit entries: once, whatever happens. */
    async function traces({ id, shipmentId }: { id: string; shipmentId: string }) {
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(inArray(outboxEvents.aggregateId, [id, shipmentId]));
      const audits = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'order.parcel_closed')));
      return {
        audits,
        events: events
          .map((event) => event.type)
          .filter((type) =>
            ['order.refund_pending', 'order.returned', 'shipment.returned'].includes(type),
          )
          .sort(),
      };
    }
    const stockOf = async (variantId: string) =>
      (await app.get(InventoryService).stockFor([variantId])).get(variantId);

    it.each([
      ['card', lost, 'refund_pending', 'lost'],
      ['cod', lost, 'returned', 'lost'],
      [
        'card',
        { status: 'returning', trackingStoppedAt: new Date() },
        'refund_pending',
        'returned',
      ],
      ['cod', { status: 'in_transit', trackingStoppedAt: new Date() }, 'returned', 'returned'],
    ] as const)(
      'ends a %s order whose parcel is %o as %s, once, and leaves the stock alone',
      async (method, parcel, status, shipment) => {
        const order = await sent(method, parcel);
        const before = await stockOf(order.variantId);

        const response = await close(order.id);

        expect(response.statusCode).toBe(200);
        const body = adminOrderSchema.parse(response.json());
        expect(body).toMatchObject({ status, shipment: { status: shipment } });
        expect(body.allowedActions).not.toContain('close_parcel');
        expect(body.timeline.at(-1)).toMatchObject({
          event: 'parcel_returned',
          actorType: 'staff',
          actorId: staff.id,
          note: reason,
        });

        const repeat = await close(order.id, staff, 'Ще раз');
        expect(repeat.statusCode).toBe(200);
        expect(adminOrderSchema.parse(repeat.json()).timeline.at(-1)?.note).toBe(reason);
        const { audits, events } = await traces(order);
        expect(events).toEqual([`order.${status}`, 'shipment.returned']);
        expect(audits).toMatchObject([
          {
            actorId: staff.id,
            changes: {
              status: { from: 'shipped', to: status },
              shipment: { from: parcel.status, to: shipment },
              reason: { from: null, to: reason },
            },
          },
        ]);
        expect(await stockOf(order.variantId)).toEqual(before);
        expect(before).toMatchObject({ onHand: 4, reserved: 0 });
      },
    );

    it('closes it once when two staff members press at the same moment', async () => {
      const order = await sent('card', { status: 'returning', trackingStoppedAt: new Date() });
      const held = gate();
      const locked = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx.select().from(shipments).where(eq(shipments.id, order.shipmentId)).for('update');
        locked.open();
        await held.opened;
        // Neither holds the order yet: tracking locks a parcel, then its order, and must not deadlock.
        await tx
          .select()
          .from(orders)
          .where(eq(orders.id, order.id))
          .for('update', { noWait: true });
      });
      await locked.opened;
      const both = Promise.all([close(order.id), close(order.id)]);
      await waitForLockWaiters(database.db, 2);
      held.open();
      await holder;

      expect((await both).map((response) => response.statusCode)).toEqual([200, 200]);
      const { audits, events } = await traces(order);
      expect(events).toEqual(['order.refund_pending', 'shipment.returned']);
      expect(audits).toHaveLength(1);
    });

    it('refuses a parcel the shop still follows, or an order without one, with 409', async () => {
      const cancelled = await place('card');
      await apply(cancelled.id, paid);
      await apply(cancelled.id, { type: 'cancel_requested', actor: 'staff' });
      const packed = await place('cod');
      await apply(packed.id, { type: 'fulfilment_started', actor: 'staff' });
      const refused = [
        await sent('cod', { status: 'in_transit' }),
        await sent('card', { status: 'returning' }),
        { ...cancelled, shipmentId: randomUUID() },
        { ...packed, shipmentId: randomUUID() },
      ];

      for (const order of refused) {
        const response = await close(order.id);
        expect(response.statusCode).toBe(409);
        expect(code(response)).toBe('parcel_not_closable');
        expect((await traces(order)).audits).toEqual([]);
      }
    });

    it('is staff-only (403, nothing changes), and answers 404 and 400', async () => {
      const order = await sent('card', lost, { userId: customer.id });
      const forbidden = await close(order.id, customer);
      expect(forbidden.statusCode).toBe(403);
      expect(await traces(order)).toEqual({ audits: [], events: [] });
      expect((await close(randomUUID())).statusCode).toBe(404);
      const invalid = await close(order.id, staff, 'ok');
      expect(invalid.statusCode).toBe(400);
      validationProblemSchema.parse(invalid.json());
    });
  });

  describe('POST /admin/orders/{id}/late-return (#472 T9)', () => {
    const route = (id: string) => `/admin/orders/${id}/late-return`;

    async function completed(method: PaymentMethod, options: { userId?: string } = {}) {
      const order = await delivered(method, options);
      await apply(order.id, { type: 'return_period_ended', actor: 'system' });
      return order;
    }
    const auditsOf = (orderId: string) =>
      database.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityId, orderId), eq(auditLog.action, 'order.late_return_recorded')),
        );

    it.each([
      ['card', 'provider', []],
      ['cod', 'bank_transfer', ['record_refund']],
    ] as const)(
      'gives back the money of a completed %s order, which stays completed',
      async (method, refundMethod, nextActions) => {
        const order = await completed(method);

        const response = await as(staff, 'POST', route(order.id), { reason: returnReason });

        expect(response.statusCode).toBe(200);
        const body = adminOrderSchema.parse(response.json());
        expect(body.status).toBe('completed');
        expect(body.refunds).toMatchObject([
          { method: refundMethod, status: 'pending', reason: 'order', amount: { amount: TOTAL } },
        ]);
        expect(body.allowedActions).toEqual(nextActions);
        const refundId = body.refunds[0]?.id ?? '';
        expect(await auditsOf(order.id)).toMatchObject([
          {
            actorId: staff.id,
            changes: { reason: { from: null, to: returnReason }, refundId: { to: refundId } },
          },
        ]);
        const sent = await database.db
          .select({ type: outboxEvents.eventType })
          .from(outboxEvents)
          .where(eq(outboxEvents.aggregateId, refundId));
        // The provider's job sends a card refund; a transfer waits for staff.
        expect(sent.map((event) => event.type)).toEqual(
          method === 'card' ? ['refund.requested'] : [],
        );

        // A repeat, or two at once, gives nothing back twice.
        const again = await Promise.all([
          as(staff, 'POST', route(order.id), { reason: 'Ще раз' }),
          as(staff, 'POST', route(order.id), { reason: 'Ще раз' }),
        ]);
        expect(again.map((repeat) => repeat.statusCode)).toEqual([200, 200]);
        expect(adminOrderSchema.parse(again[0].json()).refunds).toHaveLength(1);
        expect(await auditsOf(order.id)).toHaveLength(1);
      },
    );

    it('closes a recorded transfer with a return receipt event, and no error', async () => {
      const order = await completed('cod');
      const late = await as(staff, 'POST', route(order.id), { reason: returnReason });
      const refundId = adminOrderSchema.parse(late.json()).refunds[0]?.id ?? '';
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId,
        reference: 'ПН-7',
      });

      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
      const body = adminOrderSchema.parse(response.json());
      expect(body.status).toBe('completed');
      expect(body.refunds).toMatchObject([{ id: refundId, status: 'succeeded' }]);
      const sent = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, refundId));
      expect(sent.map((event) => event.type)).toEqual(['refund.succeeded']);
    });

    it('gives back the payment that paid the order, beside an excess one already returned', async () => {
      const order = await completed('card');
      const before = new Date(Date.now() - 60 * MINUTE_MS);
      const [excess] = await database.db
        .insert(payments)
        .values({
          orderId: order.id,
          method: 'card',
          provider: 'liqpay',
          providerRef: randomUUID(),
          status: 'succeeded',
          excessReason: 'duplicate',
          amount: TOTAL,
          currency: 'UAH',
          idempotencyKey: randomUUID(),
          expiresAt: new Date(),
          createdAt: before,
        })
        .returning();
      await database.db.insert(refunds).values({
        paymentId: excess?.id ?? '',
        orderId: order.id,
        reason: 'excess',
        method: 'provider',
        status: 'succeeded',
        amount: TOTAL,
        currency: 'UAH',
        createdAt: before,
      });
      const view = adminOrderSchema.parse(
        (await as(staff, 'GET', `/admin/orders/${order.id}`)).json(),
      );
      expect(view.allowedActions).toEqual(['late_return']);

      const response = await as(staff, 'POST', route(order.id), { reason: returnReason });

      const [, late] = adminOrderSchema.parse(response.json()).refunds;
      expect(late).toMatchObject({ reason: 'order', status: 'pending' });
      expect(late?.paymentId).not.toBe(excess?.id);
    });

    it('leaves a refused refund alone: it is tried again or sent by transfer', async () => {
      const order = await completed('card');
      await as(staff, 'POST', route(order.id), { reason: returnReason });
      await database.db
        .update(refunds)
        .set({ status: 'failed', failureReason: 'refused' })
        .where(eq(refunds.orderId, order.id));

      const response = await as(staff, 'POST', route(order.id), { reason: returnReason });

      expect(adminOrderSchema.parse(response.json()).refunds).toMatchObject([{ status: 'failed' }]);
      expect(await auditsOf(order.id)).toHaveLength(1);
    });

    it('refuses an order that is not completed (409), a missing one (404), no reason (400)', async () => {
      const order = await delivered('card');
      const early = await as(staff, 'POST', route(order.id), { reason: returnReason });
      expect(early.statusCode).toBe(409);
      expect(code(early)).toBe('order_not_completed');
      expect(await database.db.select().from(refunds).where(eq(refunds.orderId, order.id))).toEqual(
        [],
      );
      const missing = await as(staff, 'POST', route(randomUUID()), { reason: returnReason });
      expect(missing.statusCode).toBe(404);
      const invalid = await as(staff, 'POST', route(order.id), { reason: 'ok' });
      expect(invalid.statusCode).toBe(400);
      validationProblemSchema.parse(invalid.json());
    });

    it('is staff-only: a customer cannot return even their own order (403)', async () => {
      const order = await completed('card', { userId: customer.id });

      const response = await as(customer, 'POST', route(order.id), { reason: returnReason });

      expect(response.statusCode).toBe(403);
      expect(code(response)).toBe('forbidden');
      expect(await database.db.select().from(refunds).where(eq(refunds.orderId, order.id))).toEqual(
        [],
      );
    });
  });

  describe('POST /admin/orders/{id}/refund/bank-transfer (#472)', () => {
    const route = (id: string) => `/admin/orders/${id}/refund/bank-transfer`;

    /** A returned card order; the provider refused its refund. */
    async function refusedRefundOrder(options: { userId?: string } = {}) {
      const order = await delivered('card', options);
      await as(staff, 'POST', `/admin/orders/${order.id}/return`, { reason: returnReason });
      await app.get(RefundsService).requestForOrder(order.id);
      await database.db
        .update(refunds)
        .set({ status: 'failed', failureReason: 'refused' })
        .where(eq(refunds.orderId, order.id));
      return order;
    }

    it('replaces the refused card refund by a transfer to send, then to record', async () => {
      const order = await refusedRefundOrder();
      // This app has no provider keys; refunds.int.spec.ts covers what the provider may answer.
      const check = vi
        .spyOn(app.get(RefundsService), 'settleIfReversed')
        .mockResolvedValueOnce(false);

      const response = await as(staff, 'POST', route(order.id));
      check.mockRestore();

      expect(response.statusCode).toBe(200);
      const body = adminOrderSchema.parse(response.json());
      expect(body.status).toBe('refund_pending');
      expect(body.refunds).toMatchObject([
        { method: 'provider', status: 'failed' },
        { method: 'bank_transfer', status: 'pending', amount: { amount: TOTAL } },
      ]);
      expect(body.allowedActions).toEqual(['record_refund']);
      const audits = await database.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, body.refunds[1]?.id ?? ''));
      expect(audits).toMatchObject([{ action: 'refund.switched_to_transfer', actorId: staff.id }]);

      // A repeat (a double click, a colleague) changes nothing.
      const repeat = await as(staff, 'POST', route(order.id));
      expect(repeat.statusCode).toBe(200);
      expect(adminOrderSchema.parse(repeat.json()).refunds).toHaveLength(2);

      const recorded = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: body.refunds[1]?.id,
        reference: 'ПН-8',
      });
      expect(adminOrderSchema.parse(recorded.json()).status).toBe('refunded');
    });

    it('is staff-only (403), and answers 404 for no such order', async () => {
      const order = await refusedRefundOrder({ userId: customer.id });
      const response = await as(customer, 'POST', route(order.id));
      expect(response.statusCode).toBe(403);
      const view = await as(staff, 'GET', `/admin/orders/${order.id}`);
      expect(adminOrderSchema.parse(view.json()).refunds).toHaveLength(1);
      expect((await as(staff, 'POST', route(randomUUID()))).statusCode).toBe(404);
    });

    it('refuses a card refund that was not refused with 409 refund_not_refused', async () => {
      const order = await delivered('card');
      await as(staff, 'POST', `/admin/orders/${order.id}/return`, { reason: returnReason });
      await app.get(RefundsService).requestForOrder(order.id);

      const response = await as(staff, 'POST', route(order.id));

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('refund_not_refused');
    });

    it('answers 503 and changes nothing while the provider cannot say where the money is', async () => {
      const order = await refusedRefundOrder();
      const check = vi
        .spyOn(app.get(RefundsService), 'settleIfReversed')
        .mockRejectedValueOnce(new PaymentProviderError('monobank', 'down', { retryable: true }));

      const response = await as(staff, 'POST', route(order.id));
      check.mockRestore();

      expect(response.statusCode).toBe(503);
      expect(code(response)).toBe('provider_unavailable');
      const view = await as(staff, 'GET', `/admin/orders/${order.id}`);
      expect(adminOrderSchema.parse(view.json()).refunds).toMatchObject([{ status: 'failed' }]);
    });
  });

  describe('POST /admin/orders/{id}/refund/recorded (#257)', () => {
    /** A returned COD order whose bank-transfer refund waits for staff. */
    async function waitingForTransfer(options: { userId?: string } = {}) {
      const order = await delivered('cod', options);
      await as(staff, 'POST', `/admin/orders/${order.id}/return`, { reason: returnReason });
      // What `payments.request_refund` does on `order.refund_pending`.
      await app.get(RefundsService).requestForOrder(order.id);
      const [refund] = await app.get(RefundsService).refundsForOrder(order.id);
      return { ...order, refundId: refund?.id ?? '' };
    }

    it('records the bank transfer: the refund succeeds and the order is refunded', async () => {
      const order = await waitingForTransfer();
      const before = adminOrderSchema.parse(
        (await as(staff, 'GET', `/admin/orders/${order.id}`)).json(),
      );
      expect(before.refunds).toMatchObject([
        { reason: 'order', method: 'bank_transfer', status: 'pending', reference: null },
      ]);

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: order.refundId,
        reference: 'ПН-2026-00123',
      });

      expect(response.statusCode).toBe(200);
      const body = adminOrderSchema.parse(response.json());
      expect(body.status).toBe('refunded');
      expect(body.refunds).toMatchObject([
        {
          status: 'succeeded',
          reference: 'ПН-2026-00123',
          recordedBy: staff.id,
          recordedByName: 'staff Test',
          amount: { amount: TOTAL, currency: 'UAH' },
        },
      ]);
      const refundId = body.refunds[0]?.id ?? '';
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, refundId));
      expect(events.map((event) => event.type)).toEqual(['refund.succeeded']);
      const audits = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, refundId), eq(auditLog.action, 'refund.recorded')));
      expect(audits).toMatchObject([{ actorId: staff.id }]);

      // A repeat changes nothing; another number for it is not dropped silently (#472 T11).
      const repeat = (reference: string) =>
        as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
          refundId: order.refundId,
          reference,
        });
      expect((await repeat('ПН-2026-00123')).statusCode).toBe(200);
      const different = await repeat('інший');
      expect([different.statusCode, code(different)]).toEqual([409, 'refund_recorded_differently']);
      const after = await as(staff, 'GET', `/admin/orders/${order.id}`);
      expect(adminOrderSchema.parse(after.json()).refunds[0]?.reference).toBe('ПН-2026-00123');
    });

    it('is staff-only: a customer cannot record their own refund as sent (403, nothing changes)', async () => {
      const order = await waitingForTransfer({ userId: customer.id });

      const response = await as(customer, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: order.refundId,
        reference: 'ПН-2026-00999',
      });

      expect(response.statusCode).toBe(403);
      expect(code(response)).toBe('forbidden');
      const view = adminOrderSchema.parse(
        (await as(staff, 'GET', `/admin/orders/${order.id}`)).json(),
      );
      expect(view.status).toBe('refund_pending');
      expect(view.refunds).toMatchObject([
        {
          method: 'bank_transfer',
          status: 'pending',
          reference: null,
          recordedBy: null,
          recordedByName: null,
        },
      ]);
      const refundEvents = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, view.refunds[0]?.id ?? ''));
      expect(refundEvents.map((event) => event.type)).not.toContain('refund.succeeded');
    });

    it('takes no reference too', async () => {
      const order = await waitingForTransfer();
      const response = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: order.refundId,
      });
      expect(response.statusCode).toBe(200);
      expect(adminOrderSchema.parse(response.json()).refunds[0]?.reference).toBeNull();
    });

    it('refuses an order with no bank transfer waiting (a card refund) with 409 refund_not_recordable', async () => {
      const order = await delivered('card');
      await as(staff, 'POST', `/admin/orders/${order.id}/return`, { reason: returnReason });
      await app.get(RefundsService).requestForOrder(order.id);
      const [refund] = await app.get(RefundsService).refundsForOrder(order.id);

      const response = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: refund?.id,
      });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('refund_not_recordable');
      expect(
        adminOrderSchema.parse((await as(staff, 'GET', `/admin/orders/${order.id}`)).json())
          .refunds,
      ).toMatchObject([{ method: 'provider', status: 'pending' }]);
    });

    it('answers 404 for no such order, 400 for a reference over 100 characters', async () => {
      const missing = await as(staff, 'POST', `/admin/orders/${randomUUID()}/refund/recorded`, {
        refundId: randomUUID(),
      });
      expect(missing.statusCode).toBe(404);
      const order = await waitingForTransfer();
      const invalid = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {
        refundId: order.refundId,
        reference: 'x'.repeat(101),
      });
      expect(invalid.statusCode).toBe(400);
      // Which refund must be said (#484 X4).
      const unnamed = await as(staff, 'POST', `/admin/orders/${order.id}/refund/recorded`, {});
      expect(unnamed.statusCode).toBe(400);
    });
  });

  describe('POST /admin/orders/{id}/receipt/recorded (#433 R3)', () => {
    const CODE = () => `FN-${randomUUID().slice(0, 12)}`;

    /** A paid order whose sale receipt Checkbox refused, and its return's too if asked. */
    async function missingReceipt(
      options: {
        method?: PaymentMethod;
        collected?: boolean;
        status?: 'pending' | 'failed';
        withReturn?: boolean;
        userId?: string;
      } = {},
    ) {
      const { method = 'card', status = 'failed' } = options;
      const order = await place(method, options);
      if (method === 'card') {
        await attempt(order.id, 'processing');
        await database.db
          .update(payments)
          .set({ status: 'succeeded' })
          .where(eq(payments.orderId, order.id));
      } else if (options.collected === true) {
        await database.db.transaction((tx) =>
          app.get(PaymentsService).markCodCollected(order.id, tx),
        );
      }
      const [payment] = await app.get(PaymentsService).paymentsForOrder(order.id);
      const paymentId = payment?.id ?? '';
      const failure = { amount: TOTAL, status, ...(status === 'failed' && FAILURE) };
      const [sale] = await database.db
        .insert(fiscalReceipts)
        .values({ orderId: order.id, kind: 'sale', paymentId, ...failure })
        .returning({ id: fiscalReceipts.id });
      let returnId = '';
      if (options.withReturn === true) {
        const [refund] = await database.db
          .insert(refunds)
          .values({
            paymentId,
            orderId: order.id,
            reason: 'manual',
            method: 'provider',
            status: 'succeeded',
            amount: TOTAL,
            currency: 'UAH',
          })
          .returning();
        const [row] = await database.db
          .insert(fiscalReceipts)
          .values({ orderId: order.id, kind: 'return', refundId: refund?.id ?? '', ...failure })
          .returning({ id: fiscalReceipts.id });
        returnId = row?.id ?? '';
      }
      return { ...order, receiptId: sale?.id ?? '', returnId };
    }
    const FAILURE = { failureReason: 'receipt.payment_sum_too_small' };

    const record = (
      orderId: string,
      payload: { receiptId?: string; fiscalCode?: string },
      who = staff,
    ) => as(who, 'POST', `/admin/orders/${orderId}/receipt/recorded`, payload);

    const view = async (orderId: string) =>
      adminOrderSchema.parse((await as(staff, 'GET', `/admin/orders/${orderId}`)).json());

    const audits = (receiptId: string) =>
      database.db.select().from(auditLog).where(eq(auditLog.entityId, receiptId));

    /** Both requests wait for the order's receipts, then go on one after the other. */
    async function atOnce(orderId: string, both: () => Promise<{ statusCode: number }>[]) {
      const held = gate();
      const release = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx
          .select()
          .from(fiscalReceipts)
          .where(eq(fiscalReceipts.orderId, orderId))
          .for('update');
        held.open();
        await release.opened;
      });
      await held.opened;
      const answers = both();
      await waitForLockWaiters(database.db, 2);
      release.open();
      await holder;
      return (await Promise.all(answers)).map(({ statusCode }) => statusCode).sort();
    }

    it('records it with who did it, and nothing waits for staff any more', async () => {
      const order = await missingReceipt();
      const fiscalCode = CODE();
      const waiting = async () => {
        const list = await as(staff, 'GET', '/admin/attention?limit=100');
        const found = await as(staff, 'GET', '/admin/orders?problem=receipt_failed&limit=100');
        return [
          attentionListSchema.parse(list.json()).items.some((item) => item.id === order.receiptId),
          adminOrderListSchema.parse(found.json()).items.some((item) => item.id === order.id),
        ];
      };
      expect(await waiting()).toEqual([true, true]);
      const before = await view(order.id);
      expect(before.receipts).toMatchObject([{ status: 'failed', recordable: true }]);
      expect(before.allowedActions).toContain('record_receipt');

      const response = await record(order.id, {
        receiptId: order.receiptId,
        fiscalCode: ` ${fiscalCode} `,
      });

      expect(response.statusCode).toBe(200);
      const after = adminOrderSchema.parse(response.json());
      expect(after.receipts).toMatchObject([
        {
          status: 'issued',
          fiscalCode,
          taxUrl: null,
          issuedAt: null,
          failureReason: 'receipt.payment_sum_too_small',
          recordable: false,
          recordedAt: expect.any(String) as unknown,
          recordedBy: staff.id,
          recordedByName: 'staff Test',
        },
      ]);
      expect(after.allowedActions).not.toContain('record_receipt');
      expect(after.status).toBe(before.status);
      expect(await waiting()).toEqual([false, false]);
      expect(await audits(order.receiptId)).toMatchObject([
        {
          actorId: staff.id,
          action: 'fiscal_receipt.recorded_by_hand',
          entityType: 'fiscal_receipt',
          changes: {
            status: { from: 'failed', to: 'issued' },
            fiscalCode: { from: null, to: fiscalCode },
          },
        },
      ]);
    });

    it('takes a repeat of the same number from anybody, and refuses another one with 409', async () => {
      const order = await missingReceipt();
      const { receiptId } = order;
      const fiscalCode = CODE();
      await record(order.id, { receiptId, fiscalCode });

      expect((await record(order.id, { receiptId, fiscalCode })).statusCode).toBe(200);
      const colleague = await signIn('staff');
      expect((await record(order.id, { receiptId, fiscalCode }, colleague)).statusCode).toBe(200);
      const different = await record(order.id, { receiptId, fiscalCode: CODE() }, colleague);
      expect([different.statusCode, code(different)]).toEqual([
        409,
        'receipt_recorded_differently',
      ]);

      expect((await view(order.id)).receipts).toMatchObject([{ fiscalCode, recordedBy: staff.id }]);
      expect(await audits(receiptId)).toHaveLength(1);
    });

    it.each([
      ['the same number', () => ['FN-SAME', 'FN-SAME'], [200, 200]],
      ['two numbers', () => [CODE(), CODE()], [200, 409]],
    ] as const)('two people at once with %s record it once', async (_case, codes, expected) => {
      const { id, receiptId } = await missingReceipt();

      const answers = await atOnce(id, () =>
        codes().map((fiscalCode) => record(id, { receiptId, fiscalCode })),
      );

      expect(answers).toEqual(expected);
      expect(await audits(receiptId)).toHaveLength(1);
    });

    it("refuses a number another receipt has, also when a sale's and its return's come at once", async () => {
      const first = await missingReceipt();
      const fiscalCode = CODE();
      await record(first.id, { receiptId: first.receiptId, fiscalCode });
      const order = await missingReceipt({ withReturn: true });

      const taken = await record(order.id, { receiptId: order.receiptId, fiscalCode });
      expect([taken.statusCode, code(taken)]).toEqual([409, 'fiscal_code_taken']);

      const same = CODE();
      const answers = await atOnce(order.id, () =>
        [order.receiptId, order.returnId].map((receiptId) =>
          record(order.id, { receiptId, fiscalCode: same }),
        ),
      );
      expect(answers).toEqual([200, 409]);
    });

    it('records a sale and its return, each with its own number', async () => {
      const order = await missingReceipt({ withReturn: true });

      for (const receiptId of [order.returnId, order.receiptId]) {
        expect((await record(order.id, { receiptId, fiscalCode: CODE() })).statusCode).toBe(200);
      }

      expect((await view(order.id)).receipts).toMatchObject([
        { kind: 'sale', status: 'issued' },
        { kind: 'return', status: 'issued' },
      ]);
    });

    it('refuses one the shop still tries or has issued with 409 receipt_not_recordable', async () => {
      const order = await missingReceipt({ status: 'pending' });
      const refused = async () => {
        const response = await record(order.id, {
          receiptId: order.receiptId,
          fiscalCode: CODE(),
        });
        expect([response.statusCode, code(response)]).toEqual([409, 'receipt_not_recordable']);
        const [receipt] = (await view(order.id)).receipts;
        expect(receipt).toMatchObject({ recordable: false, recordedAt: null });
        return receipt;
      };
      expect(await refused()).toMatchObject({ status: 'pending', fiscalCode: null });

      await database.db
        .update(fiscalReceipts)
        .set({ status: 'issued', fiscalCode: 'FC-OURS', issuedAt: new Date() })
        .where(eq(fiscalReceipts.id, order.receiptId));
      expect(await refused()).toMatchObject({ status: 'issued', fiscalCode: 'FC-OURS' });
      expect(await audits(order.receiptId)).toEqual([]);
    });

    it('takes a cash-on-delivery sale only once the parcel is collected', async () => {
      const waiting = await missingReceipt({ method: 'cod' });
      const early = await record(waiting.id, { receiptId: waiting.receiptId, fiscalCode: CODE() });
      expect([early.statusCode, code(early)]).toEqual([409, 'receipt_not_recordable']);
      expect((await view(waiting.id)).receipts).toMatchObject([
        { status: 'failed', recordable: false },
      ]);

      const paidFor = await missingReceipt({ method: 'cod', collected: true });
      const due = await record(paidFor.id, { receiptId: paidFor.receiptId, fiscalCode: CODE() });
      expect(due.statusCode).toBe(200);
    });

    it('is staff-only: a customer cannot record a receipt of their own order (403)', async () => {
      const order = await missingReceipt({ userId: customer.id });

      const payload = { receiptId: order.receiptId, fiscalCode: CODE() };
      const response = await record(order.id, payload, customer);

      expect([response.statusCode, code(response)]).toEqual([403, 'forbidden']);
      expect((await view(order.id)).receipts).toMatchObject([{ status: 'failed' }]);
      expect(await audits(order.receiptId)).toEqual([]);
    });

    it("answers 404 for no such order and for another order's receipt", async () => {
      const order = await missingReceipt();
      const other = await missingReceipt();
      const payload = { receiptId: order.receiptId, fiscalCode: CODE() };
      for (const orderId of [randomUUID(), other.id]) {
        const response = await record(orderId, payload);
        expect([response.statusCode, code(response)]).toEqual([404, 'not_found']);
      }
      expect((await view(order.id)).receipts).toMatchObject([{ status: 'failed' }]);
    });

    it.each([
      ['no number', { fiscalCode: undefined }],
      ['a blank number', { fiscalCode: '  ' }],
      ['a number with a space', { fiscalCode: 'FN 123' }],
      ['a number over 64 characters', { fiscalCode: 'x'.repeat(65) }],
      ['no receipt', { receiptId: undefined }],
    ])('answers 400 for %s', async (_case, wrong) => {
      const order = await missingReceipt();
      const payload = { receiptId: order.receiptId, fiscalCode: 'FN-1', ...wrong };
      const response = await record(order.id, payload);
      expect(response.statusCode).toBe(400);
      validationProblemSchema.parse(response.json());
    });
  });
});
