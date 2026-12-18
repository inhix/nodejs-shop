import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { paymentEvents, payments } from '../../src/payments/payments.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import {
  CHECK_VIOLATION,
  rejection,
  createTestDatabase,
  UNIQUE_VIOLATION,
} from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

type NewPayment = typeof payments.$inferInsert;

// #185 J5, J16: the shapes the payment code relies on, held by the database, so a future bug is
// a clear constraint error at the write rather than a 500 somewhere later.
describe('payment rows the database refuses (real Postgres)', () => {
  let database: MigratedDatabase;
  let orderId: string;

  beforeAll(async () => {
    database = await createTestDatabase();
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
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 1_000 })
      .returning();
    const orders = new OrdersService(database.db, new OutboxService(database.db));
    const placed = await database.db.transaction((tx) =>
      orders.placeOrder(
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
              unitPriceAmount: 1_000,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: new Date(Date.now() + 30 * 60_000),
        },
        tx,
      ),
    );
    orderId = placed.id;
  });

  afterAll(async () => {
    await database.stop();
  });

  const card = (values: Partial<NewPayment> = {}): NewPayment => ({
    orderId,
    method: 'card',
    provider: 'monobank',
    amount: 1_000,
    currency: 'UAH',
    idempotencyKey: randomUUID(),
    expiresAt: new Date(Date.now() + 20 * 60_000),
    ...values,
  });

  const cod = (values: Partial<NewPayment> = {}): NewPayment => ({
    orderId,
    method: 'cod',
    provider: 'nova_poshta',
    amount: 1_000,
    currency: 'UAH',
    ...values,
  });

  it('accepts a well-formed card attempt and COD payment', async () => {
    await database.db.insert(payments).values(card({ providerRef: `inv-${randomUUID()}` }));
    await database.db.insert(payments).values(cod());
  });

  // Rows are built when each test runs: `orderId` exists only after `beforeAll`.
  it.each([
    [
      'a card attempt without its idempotency key',
      () => card({ idempotencyKey: null }),
      'payments_card_shape',
    ],
    ['a card attempt without its deadline', () => card({ expiresAt: null }), 'payments_card_shape'],
    ['a COD payment with a deadline', () => cod({ expiresAt: new Date() }), 'payments_card_shape'],
    [
      'a payment page without the provider’s invoice',
      () => card({ paymentAction: { kind: 'redirect', url: 'https://pay.example' } }),
      'payments_action_has_ref',
    ],
    [
      'a payment page that is not an object',
      () =>
        card({
          providerRef: `inv-${randomUUID()}`,
          paymentAction: ['not', 'an', 'action'] as unknown as NewPayment['paymentAction'],
        }),
      'payments_action_object',
    ],
    [
      'a settlement time on a payment that did not succeed',
      () => card({ settledAt: new Date() }),
      'payments_settled_only_succeeded',
    ],
  ] as const)('refuses %s', async (_name, row, constraint) => {
    expect(await rejection(database.db.insert(payments).values(row()))).toMatchObject({
      code: CHECK_VIOLATION,
      constraint,
    });
  });

  it('refuses a second COD payment for one order', async () => {
    const existing = await database.db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.method, 'cod')));
    if (existing.length === 0) await database.db.insert(payments).values(cod());

    expect(await rejection(database.db.insert(payments).values(cod()))).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'payments_one_cod_per_order',
    });
  });

  it('counts one succeeded payment per order; any other must be excess', async () => {
    const succeeded = () => card({ providerRef: `inv-${randomUUID()}`, status: 'succeeded' });
    await database.db.insert(payments).values(succeeded());
    // Paid twice, or after the order was cancelled: still recorded, as money to give back.
    await database.db.insert(payments).values({ ...succeeded(), excessReason: 'duplicate' });
    await database.db.insert(payments).values({ ...succeeded(), excessReason: 'duplicate' });

    expect(await rejection(database.db.insert(payments).values(succeeded()))).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'payments_one_counted_per_order',
    });
  });

  it('refuses an applied or stale provider update that names no payment', async () => {
    for (const outcome of ['applied', 'stale'] as const) {
      expect(
        await rejection(
          database.db.insert(paymentEvents).values({
            provider: 'monobank',
            dedupKey: randomUUID(),
            outcome,
            payload: {},
          }),
        ),
      ).toMatchObject({ code: CHECK_VIOLATION, constraint: 'payment_events_outcome_has_payment' });
    }
    // An update for a payment we do not know is recorded as ignored, with none.
    await database.db
      .insert(paymentEvents)
      .values({ provider: 'monobank', dedupKey: randomUUID(), outcome: 'ignored', payload: {} });
  });
});
