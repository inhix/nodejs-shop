import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { assistantEventSchema, sessionSchema } from '@shop/contracts';
import type { Role, User } from '@shop/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { ShopLookups } from '../../src/assistant/shop-lookups.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { withExtras } from '../../src/dev/fake-claude-extras.js';
import { createFakeClaude } from '../../src/dev/fake-claude.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
/** Everything about the customer, and what a colleague typed: none of it may leave the shop. */
const PRIVATE = {
  lastName: 'Приватненко',
  firstName: 'Соломія',
  paternalName: 'Остапівна',
  email: 'solomiia@example.com',
  phone: '+380501234567',
};
/** The pickup point of `addPickupPoint`, also named by Nova Poshta's own text. */
const PLACE = ['Київ', 'Пирогівський'];
const NOTE = 'Соломія передзвонила і відмовилась';

describe("the helper's lookups (#549)", () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let headers: Record<string, string>;
  let order: { id: string; number: number };
  let productId: string;
  let received: string[] = [];
  const fake = withExtras(createFakeClaude());
  const claude = createServer((request, response) => {
    request.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')));
    void fake(request, response);
  });

  beforeAll(async () => {
    database = await createTestDatabase();
    const { db } = database;
    await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        ANTHROPIC_API_KEY: 'fake',
        ANTHROPIC_API_URL: `http://127.0.0.1:${String((claude.address() as AddressInfo).port)}`,
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    await db.insert(users).values({
      email: 'staff@example.com',
      passwordHash: await hashPassword(PASSWORD),
      role: 'staff',
      firstName: 'Тест',
      lastName: 'Працівник',
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'staff@example.com', password: PASSWORD },
    });
    const session = await pastSecondFactor(db, sessionSchema.parse(login.json()).token);
    headers = { authorization: `Bearer ${session}` };

    const [category] = await db
      .insert(categories)
      .values({ slug: 'fabric', name: { uk: 'Тканини' } })
      .returning();
    const [product] = await db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        slug: 'linen',
        name: { uk: 'Льон м’який' },
        status: 'active',
      })
      .returning();
    productId = product?.id ?? '';
    const [variant] = await db
      .insert(productVariants)
      .values({
        productId,
        sku: 'LEN-1',
        priceAmount: 5_000,
        measure: 'length',
        minQuantity: 5,
        attributes: { color: 'синій' },
      })
      .returning();
    const variantId = variant?.id ?? '';
    await db.insert(stockLevels).values({ variantId, onHand: 27, reserved: 13 });

    const point = await addPickupPoint(db);
    const orders = app.get(OrdersService);
    order = await db.transaction((tx) =>
      orders.placeOrder(
        {
          userId: null,
          paymentMethod: 'cod',
          customer: PRIVATE,
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Льон м’який' },
              sku: 'LEN-1',
              attributes: {},
              unitPriceAmount: 5_000,
              quantity: 13,
              measure: 'length',
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: null,
          delivery: {
            pickupPointId: point.id,
            snapshot: {
              carrier: 'nova_poshta',
              kind: 'branch',
              number: '1',
              name: 'Відділення №1: вул. Пирогівський шлях, 135',
              shortAddress: 'Київ, вул. Пирогівський шлях, 135',
              city: 'Київ',
              region: 'Київська',
            },
          },
        },
        tx,
      ),
    );
    await db.transaction((tx) =>
      orders.applyEvent(order.id, { type: 'fulfilment_started', actor: 'staff' }, null, tx, {
        note: NOTE,
      }),
    );
    await db.insert(shipments).values({
      orderId: order.id,
      pickupPointId: point.id,
      carrier: 'nova_poshta',
      status: 'failed',
      errorCodes: ['20000300434'],
      carrierStatus: 'Прибула у відділення, Київ',
      weightGrams: 500,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      declaredValueAmount: 65_000,
    });
  });

  beforeEach(() => {
    received = [];
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
    claude.closeAllConnections();
    claude.close();
  });

  async function ask(text: string, page = '/orders'): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/assistant/questions',
      headers,
      payload: { page, messages: [{ role: 'user', text }] },
    });
    const events = response.body
      .trimEnd()
      .split('\n')
      .map((line) => assistantEventSchema.parse(JSON.parse(line)));
    expect(events.at(-1)).toEqual({ type: 'end', reason: 'complete' });
    return events.map((event) => (event.type === 'text' ? event.text : '')).join('');
  }

  it('shows an order, what is wrong with it and what staff can press', async () => {
    const answer = await ask(`Замовлення ${String(order.number)}`);
    expect(answer).toContain(`/orders?q=${String(order.number)}`);
    expect(answer).toContain('Статус: «Збирається»');
    expect(answer).toContain('Льон м’який (LEN-1), 1,3 м');
    expect(answer).toContain('Накладна: не створено');
    expect(answer).toContain('Нова пошта не приймає номер телефону покупця.');
    expect(answer).toContain('Потребує уваги: «Накладну не створено»');
    expect(answer).toMatch(/Кнопки, які зараз є для цього замовлення .*: .*«Скасувати замовлення»/);
  });

  it("finds the order on the person's screen without giving Claude its ID", async () => {
    const answer = await ask('Це замовлення', `/orders/${order.id}`);
    expect(answer).toContain(`Замовлення №${String(order.number)}`);
    expect(received.join('')).not.toContain(order.id);
    expect(await ask('Це замовлення', '/orders')).toContain('Такого замовлення немає.');
  });

  it("never gives Claude the customer's data, the address or a colleague's notes", async () => {
    await ask(`Замовлення ${String(order.number)}`);
    await ask('Що потребує уваги?');
    const sent = received.join('');
    expect(sent).toContain('Збирається');
    for (const secret of [...Object.values(PRIVATE), '0501234567', ...PLACE, NOTE, 'Працівник']) {
      expect(sent).not.toContain(secret);
    }
  });

  it('finds an order by its number only, never by a phone (#573)', async () => {
    // The customer's phone, as the list's search takes it.
    for (const phone of ['0501234567', '501234567']) {
      const answer = await ask(`Замовлення ${phone}`);
      expect(answer).toContain('Такого замовлення немає.');
      expect(answer).not.toContain(String(order.number));
    }
  });

  it('gives each person only the lookups their role may use (#573)', () => {
    const lookups = (role: Role) =>
      app
        .get(ShopLookups)
        .for({ role } as User, '/orders')
        .map(({ name }) => name);
    expect(lookups('staff')).toHaveLength(4);
    expect(lookups('customer')).toEqual([]);
  });

  it('shows what there is to do', async () => {
    const answer = await ask('Що потребує уваги?');
    expect(answer).toContain(`Замовлення №${String(order.number)}`);
    expect(answer).toContain('«Накладну не створено», чекає з');
  });

  it('finds a product with its price and stock, and what is running out', async () => {
    const found = await ask('Товар: льон');
    expect(found).toContain(`/products/${productId}`);
    expect(found).toMatch(
      /LEN-1 \(синій\): 500,00\s₴ за метр, можна продати 1,4 м, у замовленнях 1,3 м/,
    );
    expect(await ask('Товар: шовк')).toContain('Таких товарів не знайдено.');
    expect(await ask('Що закінчується?')).toMatch(/Закінчилися: 0\n.*3 метри: 1\n- Льон м’який/);
  });
});
