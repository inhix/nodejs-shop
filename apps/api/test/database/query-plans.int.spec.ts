import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import type { PoolClient, QueryConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { createDatabase } from '../../src/database/drizzle.js';
import { encodeCursor } from '../../src/http/cursor.js';
import type { Database } from '../../src/database/drizzle.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { PaymentProvider } from '../../src/payments/payment-provider.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { OutboxRelay } from '../../src/platform/outbox/outbox-relay.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import type { JobRunner } from '../../src/platform/queue/job-runner.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

interface Statement {
  readonly text: string;
  readonly values: readonly unknown[];
}

/**
 * The hot queries, exactly as the services send them, must be able to use the index meant for
 * them (#185 J16, area K item 4). Each is captured from the real service call, then explained
 * with sequential scans off: if the index's predicate no longer matches the query (a changed
 * filter, a dropped index), Postgres cannot use it and the test names the query. A one-off run
 * on realistic volumes, with sequential scans allowed, is in the PR that added this test.
 */
describe('hot queries use their indexes (real Postgres)', () => {
  let database: MigratedDatabase;
  let pool: Pool;
  let db: Database;
  const statements: Statement[] = [];

  /** Records every statement sent through the pool or one of its clients. */
  function record(query: unknown, values: unknown) {
    const config = (typeof query === 'string' ? { text: query } : query) as QueryConfig;
    // Drizzle passes the values as the second argument; a config object may carry its own.
    const given = Array.isArray(values) ? values : (config.values ?? []);
    statements.push({ text: config.text, values: given as unknown[] });
  }

  beforeAll(async () => {
    database = await createTestDatabase();
    pool = new Pool({ connectionString: database.url });
    // Every new connection's `query` is recorded; the pool's own methods stay untouched.
    pool.on('connect', (client: PoolClient) => {
      const clientQuery = client.query.bind(client);
      client.query = ((query: unknown, ...rest: unknown[]) => {
        record(query, rest[0]);
        return (clientQuery as (...args: unknown[]) => unknown)(query, ...rest);
      }) as typeof client.query;
    });
    db = createDatabase(pool);
    await seedOrders();
  });

  /**
   * 20 000 unpaid guest card orders from 1 000 carts, copied from one real order, then ANALYZE:
   * with statistics the planner picks by selectivity, as it will in production. On empty tables
   * any index on the same partial predicate looks equally cheap.
   */
  async function seedOrders(): Promise<void> {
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
    const seed = await database.db.transaction((tx) =>
      new OrdersService(database.db, new OutboxService(database.db)).placeOrder(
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
          guestCartTokenHash: 'seed',
        },
        tx,
      ),
    );
    await database.pool.query(
      `INSERT INTO orders (access_token_hash, guest_cart_token_hash, status, payment_method,
         customer_email, customer_phone, customer_last_name, customer_first_name, currency, subtotal_amount, discount_amount,
         shipping_amount, total_amount, payment_due_at, locale)
       SELECT md5('token' || g), md5('cart' || (g % 1000)), status, payment_method,
         customer_email, customer_phone, customer_last_name, customer_first_name, currency, subtotal_amount, discount_amount,
         shipping_amount, total_amount, payment_due_at + (g || ' seconds')::interval, locale
       FROM orders, generate_series(1, 20000) AS g
       WHERE orders.id = $1`,
      [seed.id],
    );
    // And 200 COD orders, so one status is rare, as most are among a real shop's orders.
    await database.pool.query(
      `INSERT INTO orders (access_token_hash, status, payment_method, customer_email,
         customer_phone, customer_last_name, customer_first_name, currency, subtotal_amount,
         discount_amount, shipping_amount, total_amount, locale)
       SELECT md5('cod-token' || g), 'confirmed', 'cod', customer_email, '+380671234567',
         customer_last_name, customer_first_name, currency, subtotal_amount, discount_amount,
         shipping_amount, total_amount, locale
       FROM orders, generate_series(1, 200) AS g
       WHERE orders.id = $1`,
      [seed.id],
    );
    await database.pool.query('ANALYZE orders');
  }

  afterAll(async () => {
    vi.restoreAllMocks();
    await pool.end();
    await database.stop();
  });

  /** Runs `work` and returns the statements it sent that mention `table`. */
  async function captured(table: string, work: () => Promise<unknown>): Promise<Statement[]> {
    statements.length = 0;
    await work();
    const mentions = new RegExp(`\\b${table}\\b`);
    return statements.filter((statement) => mentions.test(statement.text));
  }

  /** The index names in the plan of `statement`, with sequential scans switched off. */
  async function indexesUsed(statement: Statement): Promise<string[]> {
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const result = await client.query<{ 'QUERY PLAN': unknown }>({
        text: `EXPLAIN (FORMAT JSON) ${statement.text}`,
        values: [...statement.values],
      });
      const plan = JSON.stringify(result.rows[0]?.['QUERY PLAN']);
      return [...plan.matchAll(/"Index Name":"([^"]+)"/g)].map((match) => match[1] ?? '');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  async function plansFor(table: string, work: () => Promise<unknown>): Promise<string[][]> {
    const found = await captured(table, work);
    expect(found.length).toBeGreaterThan(0);
    return Promise.all(found.map((statement) => indexesUsed(statement)));
  }

  const orders = () => new OrdersService(db, new OutboxService(db));

  it('reconciliation: open attempts by payments_open_idx, recent failed ones by payments_closed_idx', async () => {
    const payments = new PaymentsService(
      db,
      orders(),
      new Map(),
      new Set(),
      undefined,
      new OutboxService(db),
      new RefundsService(db, orders(), new OutboxService(db), new Map()),
    );
    const plans = await plansFor('payments', () => payments.reconcileOpenAttempts(new Date()));
    expect(plans.flat()).toEqual(
      expect.arrayContaining(['payments_open_idx', 'payments_closed_idx']),
    );
  });

  it('the refund catch-up finds excess payments by payments_excess_idx (#424)', async () => {
    const refunds = new RefundsService(db, orders(), new OutboxService(db), new Map());
    const plans = await plansFor('payments', () => refunds.requestMissing(new Date()));
    expect(plans.flat()).toContain('payments_excess_idx');
  });

  it('order expiry pages by orders_payment_due_idx, also past the first page', async () => {
    const plans = await plansFor('orders', () =>
      orders().unpaidPastDue(new Date(), 100, {
        dueAt: new Date(),
        id: '01a26900-0000-7000-8000-000000000000',
      }),
    );
    expect(plans.flat()).toContain('orders_payment_due_idx');
  });

  it('the COD limit counts by orders_open_cod_phone_idx', async () => {
    const plans = await plansFor('orders', () =>
      db.transaction((tx) => orders().lockAndCountOpenCodOrders('+380501234567', tx)),
    );
    expect(plans.flat()).toContain('orders_open_cod_phone_idx');
  });

  it('unpaid card orders count by orders_guest_cart_unpaid_idx and orders_user_id_idx', async () => {
    const guest = await plansFor('orders', () =>
      db.transaction((tx) => orders().countUnpaidCardOrders({ guestCartTokenHash: 'x' }, tx)),
    );
    const customer = await plansFor('orders', () =>
      db.transaction((tx) =>
        orders().countUnpaidCardOrders({ userId: '01a26900-0000-7000-8000-000000000000' }, tx),
      ),
    );
    expect(guest.flat()).toContain('orders_guest_cart_unpaid_idx');
    expect(customer.flat()).toContain('orders_user_id_idx');
  });

  // Both indexes on (…, created_at, id) are needed (#247): neither serves the other's query.
  it('staff’s order list pages by orders_created_at_id_idx, or by status', async () => {
    const all = await plansFor('orders', () => orders().adminList({ limit: 50 }));
    const byStatus = await plansFor('orders', () =>
      orders().adminList({ statuses: ['confirmed'], limit: 50 }),
    );
    const nextPage = await plansFor('orders', () =>
      orders().adminList({
        statuses: ['confirmed'],
        limit: 50,
        cursor: encodeCursor({ placedAt: new Date().toISOString(), id: randomUUID() }),
      }),
    );
    expect(all.flat()).toContain('orders_created_at_id_idx');
    expect(byStatus.flat()).toContain('orders_status_created_at_id_idx');
    expect(nextPage.flat()).toContain('orders_status_created_at_id_idx');
  });

  it('sealed-token clean-up finds its rows by orders_sealed_token_idx', async () => {
    const plans = await plansFor('orders', () => orders().clearSealedTokens(new Date(), 500));
    expect(plans.flat()).toContain('orders_sealed_token_idx');
  });

  it('the outbox relay reads unpublished events by outbox_events_unpublished_idx', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // `publishBatch` reads before it ever needs the runner (there are no rows to add).
    const runner = Object.create(null) as JobRunner;
    const relay = new OutboxRelay(db, runner, []);
    const plans = await plansFor('outbox_events', () => relay.publishBatch());
    expect(plans.flat()).toContain('outbox_events_unpublished_idx');
  });

  it('the look for outside refunds reads the last 30 days by the primary key (#472)', async () => {
    // A paid order every 20 minutes for 9 months.
    await database.pool.query(
      `INSERT INTO payments (id, order_id, method, provider, provider_ref, status, amount, currency,
         idempotency_key, expires_at)
       SELECT uuidv7(n * interval '-20 minutes'), id, 'card', 'monobank', 'inv' || n, 'succeeded',
         total_amount, 'UAH', 'key' || n, now()
       FROM (SELECT id, total_amount, row_number() OVER () AS n FROM orders) AS o`,
    );
    await database.pool.query('ANALYZE payments');
    const providers = new Map([
      ['monobank', { fetchStatus: () => Promise.resolve(null) } as unknown as PaymentProvider],
    ] as const);
    const payments = new PaymentsService(
      db,
      orders(),
      providers,
      new Set(),
      undefined,
      new OutboxService(db),
      new RefundsService(db, orders(), new OutboxService(db), providers),
    );
    const plans = await plansFor('payments', () => payments.findOutsideRefunds(new Date()));
    expect(plans.flat()).toContain('payments_pkey');
  });
});
