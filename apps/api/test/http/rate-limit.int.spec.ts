import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { cartSchema, problemDetailsSchema, sessionSchema } from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { SetupServer } from 'msw/node';
import { and, eq } from 'drizzle-orm';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { loginAccountKey, RateLimiter } from '../../src/http/rate-limit/rate-limiter.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { REDIS_CLIENT } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { startHibpMock } from '../support/hibp.js';
import { composeImage } from '../support/images.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_CARD_PAYMENTS, UNUSED_STORAGE } from '../support/config.js';

const PASSWORD = 'correct horse battery staple';
const NEXT_JS_SUBNET = '10.0.0.0/24';
const NEXT_JS_SERVER = '10.0.0.5';
const ALB_SUBNET = '10.0.2.0/24';
const ALB = '10.0.2.7';
const WRONG = 'not the right password';

// The tests run in order and share containers; the last one stops Redis.
describe('rate limits (real Redis and Postgres)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let proxiedApp: NestFastifyApplication;
  let frontendApp: NestFastifyApplication;
  let counter = 0;

  async function startApp(env: Record<string, string> = {}) {
    const instance = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        ...UNUSED_CARD_PAYMENTS,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: redis.getConnectionUrl(),
        ...env,
      }),
    );
    await instance.init();
    await instance.getHttpAdapter().getInstance().ready();
    // Redis connects in the background (it must never block boot); until it is ready, limits
    // fail open. Wait for it, so the tests measure the limits rather than the startup race.
    const client = instance.get<RedisClient>(REDIS_CLIENT);
    const deadline = Date.now() + 10_000;
    while (!client.isReady) {
      if (Date.now() > deadline) throw new Error('Redis did not connect within 10 s');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return instance;
  }

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    hibp = startHibpMock();
    app = await startApp();
    // Behind one trusted proxy at 127.0.0.1, as the API will be behind Next.js and the ALB.
    proxiedApp = await startApp({ TRUST_PROXY: '127.0.0.1' });
    // As in production (ADR 0024): the Next.js servers' and the ALB's subnets.
    frontendApp = await startApp({ TRUST_PROXY: `${NEXT_JS_SUBNET},${ALB_SUBNET}` });
  });

  afterAll(async () => {
    await Promise.all([app.close(), proxiedApp.close(), frontendApp.close()]);
    hibp.close();
    await Promise.allSettled([database.stop(), redis.stop()]);
  });

  /** A fresh client IP per test, so limits from one test never leak into another. */
  function nextIp(): string {
    counter += 1;
    return `10.1.${String(Math.floor(counter / 250))}.${String(counter % 250)}`;
  }

  function nextEmail(): string {
    counter += 1;
    return `limited${String(counter)}@example.com`;
  }

  async function register(ip: string, email = nextEmail()) {
    return app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: ip,
      payload: { email, password: PASSWORD, firstName: 'Ліна', lastName: 'Мельник' },
    });
  }

  async function login(
    target: NestFastifyApplication,
    ip: string,
    email: string,
    password: string,
    headers: Record<string, string> = {},
  ) {
    return target.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: ip,
      headers,
      payload: { email, password },
    });
  }

  function expectRateLimited(response: {
    statusCode: number;
    headers: Record<string, unknown>;
    json: () => unknown;
  }) {
    expect(response.statusCode).toBe(429);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('rate_limited');
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  }

  it('refuses the 31st sign-up from one IP within the hour, with Retry-After', async () => {
    const ip = nextIp();
    for (let attempt = 0; attempt < RATE_LIMITS.registrationsPerIp.limit; attempt += 1) {
      expect((await register(ip)).statusCode).toBe(201);
    }
    const refused = await register(ip);
    expectRateLimited(refused);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(3600);
    expect((await register(nextIp())).statusCode).toBe(201);
  });

  it('refuses the 11th checkout from one IP within a minute (#182 H4)', async () => {
    const ip = nextIp();
    const checkout = () =>
      app.inject({
        method: 'POST',
        url: '/store/checkout',
        remoteAddress: ip,
        headers: { 'idempotency-key': randomUUID() },
        payload: {
          paymentMethod: 'card',
          customer: {
            lastName: 'Коваль',
            firstName: 'Олена',
            email: 'olena@example.com',
            phone: '050 123 45 67',
          },
          locale: 'uk',
          // No cart: `cart_empty` comes before the point is looked up.
          delivery: { pickupPointId: randomUUID() },
          expectedTotal: { amount: 0, currency: 'UAH' },
        },
      });
    // No cart: each is refused as `cart_empty`, after the limit counted it.
    for (let attempt = 0; attempt < RATE_LIMITS.checkoutsPerIp.limit; attempt += 1) {
      expect((await checkout()).statusCode).toBe(400);
    }
    expectRateLimited(await checkout());
  });

  it('refuses the 31st new guest cart from one IP, but not adding to a cart it has (#198 L14)', async () => {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        slug: `p-${randomUUID()}`,
        name: { uk: 'Кеди' },
        status: 'active',
      })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 100 })
      .returning();
    await database.db.insert(stockLevels).values({ variantId: variant?.id ?? '', onHand: 50 });
    const ip = nextIp();
    const add = (cartToken?: string) =>
      app.inject({
        method: 'POST',
        url: '/store/cart/items',
        remoteAddress: ip,
        headers: cartToken === undefined ? {} : { 'x-cart-token': cartToken },
        payload: { variantId: variant?.id, quantity: 1 },
      });

    let token: string | undefined;
    for (let attempt = 0; attempt < RATE_LIMITS.guestCartsPerIp.limit; attempt += 1) {
      const created = await add();
      expect(created.statusCode).toBe(200);
      token = created.json<{ cartToken?: string }>().cartToken;
    }
    expectRateLimited(await add());
    expect((await add(token)).statusCode).toBe(200);

    // A sample starts a guest's cart too, under the same limit (TN5 of #425).
    const [fabric] = await database.db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        slug: `p-${randomUUID()}`,
        name: { uk: 'Льон' },
        status: 'active',
        samplePriceAmount: 2_500,
      })
      .returning();
    const [colour] = await database.db
      .insert(productVariants)
      .values({
        productId: fabric?.id ?? '',
        sku: `SKU-${randomUUID()}`,
        priceAmount: 100,
        measure: 'length',
        minQuantity: 5,
        quantityStep: 1,
      })
      .returning();
    await database.db.insert(stockLevels).values({ variantId: colour?.id ?? '', onHand: 50 });
    const addSample = (from: string) =>
      app.inject({
        method: 'POST',
        url: '/store/cart/samples',
        remoteAddress: from,
        payload: { variantId: colour?.id },
      });
    expectRateLimited(await addSample(ip));
    expect((await addSample(nextIp())).statusCode).toBe(200);
  });

  /** An active variant with plenty of stock, at 100 kopiykas. */
  async function stockedVariant(): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        slug: `p-${randomUUID()}`,
        name: { uk: 'Кеди' },
        status: 'active',
      })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 100 })
      .returning();
    const variantId = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand: 500 });
    return variantId;
  }

  // What the tests of the hourly order limit share (#423 M6, M7).
  let orderable: Promise<{ variantId: string; pointId: string }> | undefined;
  let phones = 1_000_000;
  /** A fresh number: cash on delivery is limited per phone. */
  const phone = () => `050${String((phones += 1))}`;

  /** The headers of a fresh guest cart, or of the customer's own, with one item. */
  async function newCart(sessionToken?: string): Promise<Record<string, string>> {
    orderable ??= stockedVariant().then(async (variantId) => ({
      variantId,
      pointId: (await addPickupPoint(database.db)).id,
    }));
    const { variantId } = await orderable;
    const session: Record<string, string> =
      sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` };
    const added = await app.inject({
      method: 'POST',
      url: '/store/cart/items',
      // Another IP, so the limit of new carts stays out of the way.
      remoteAddress: nextIp(),
      headers: session,
      payload: { variantId, quantity: 1 },
    });
    return { ...session, 'x-cart-token': cartSchema.parse(added.json()).cartToken ?? '' };
  }

  /** A checkout from `ip`: cash on delivery, from a phone of its own, unless `options` say. */
  async function checkout(
    ip: string,
    headers: Record<string, string>,
    options: {
      paymentMethod?: PaymentMethod;
      shownTotal?: number;
      key?: string;
      phone?: string;
    } = {},
  ) {
    // Only the limit under test: the 10 checkouts a minute would refuse first.
    await app.get(RateLimiter).reset(RATE_LIMITS.checkoutsPerIp, ip);
    return app.inject({
      method: 'POST',
      url: '/store/checkout',
      remoteAddress: ip,
      headers: { 'idempotency-key': options.key ?? randomUUID(), ...headers },
      payload: {
        paymentMethod: options.paymentMethod ?? 'cod',
        customer: {
          lastName: 'Коваль',
          firstName: 'Олена',
          email: 'olena@example.com',
          phone: options.phone ?? phone(),
        },
        locale: 'uk',
        delivery: { pickupPointId: (await orderable)?.pointId },
        expectedTotal: { amount: options.shownTotal ?? 100, currency: 'UAH' },
      },
    });
  }

  /** Counts `n` orders for `ip`, as if they had been placed. */
  async function countOrders(ip: string, n: number): Promise<void> {
    for (let i = 0; i < n; i += 1) {
      await app.get(RateLimiter).consume(RATE_LIMITS.unconfirmedOrdersPerIp, ip);
    }
  }

  describe('orders without a confirmed email, per IP and hour (#423 M6, M7)', () => {
    const { limit } = RATE_LIMITS.unconfirmedOrdersPerIp;

    /** A new account's session; `change` is written to its row. */
    async function account(
      change: Partial<typeof users.$inferInsert> = { emailVerifiedAt: null },
    ): Promise<string> {
      const email = nextEmail();
      await register(nextIp(), email);
      await database.db.update(users).set(change).where(eq(users.email, email));
      // Signed in after the change: a session keeps the limits of the role it started with.
      return sessionSchema.parse((await login(app, nextIp(), email, PASSWORD)).json()).token;
    }

    function expectOrderLimit(response: Awaited<ReturnType<typeof checkout>>) {
      expect(response.statusCode).toBe(429);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('order_limit');
      const wait = Number(response.headers['retry-after']);
      expect(wait).toBeGreaterThan(60);
      expect(wait).toBeLessThanOrEqual(3600);
    }

    it('refuses the 31st, card and cash on delivery together, whatever the cart', async () => {
      const ip = nextIp();
      for (let order = 0; order < limit; order += 1) {
        const paymentMethod = order % 2 === 0 ? 'card' : 'cod';
        expect((await checkout(ip, await newCart(), { paymentMethod })).statusCode).toBe(201);
      }
      expectOrderLimit(await checkout(ip, await newCart(), { paymentMethod: 'card' }));
      expectOrderLimit(await checkout(ip, await newCart(), { paymentMethod: 'cod' }));
      // Another IP is another client.
      expect((await checkout(nextIp(), await newCart())).statusCode).toBe(201);
    }, 30_000);

    it('does not count a refused checkout, so correcting a mistake costs nothing', async () => {
      const ip = nextIp();
      await countOrders(ip, limit - 1);
      const cart = await newCart();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect((await checkout(ip, cart, { shownTotal: 99 })).statusCode).toBe(409);
      }
      expect((await checkout(ip, cart)).statusCode).toBe(201);
      expectOrderLimit(await checkout(ip, await newCart()));
    });

    it('does not count what the limit itself refused', async () => {
      const ip = nextIp();
      await countOrders(ip, limit);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expectOrderLimit(await checkout(ip, await newCart()));
      }
      await app.get(RateLimiter).release(RATE_LIMITS.unconfirmedOrdersPerIp, ip);
      expect((await checkout(ip, await newCart())).statusCode).toBe(201);
    });

    it('counts a repeated checkout once, and answers it when the limit is reached', async () => {
      const ip = nextIp();
      await countOrders(ip, limit - 2);
      const cart = await newCart();
      const same = { key: randomUUID(), phone: phone() };
      const first = await checkout(ip, cart, same);
      expect(first.statusCode).toBe(201);
      expect((await checkout(ip, cart, same)).json()).toEqual(first.json());
      expect((await checkout(ip, await newCart())).statusCode).toBe(201);
      expect((await checkout(ip, cart, same)).json()).toEqual(first.json());
      expectOrderLimit(await checkout(ip, await newCart()));
    });

    it('lets both of a double submit through for the last order of the hour', async () => {
      const ip = nextIp();
      await countOrders(ip, limit - 1);
      const cart = await newCart();
      const same = { key: randomUUID(), phone: phone() };
      const submits = await Promise.all(Array.from({ length: 4 }, () => checkout(ip, cart, same)));
      expect(submits.map((answer) => answer.statusCode)).toEqual([201, 201, 201, 201]);
      expect(new Set(submits.map((answer) => answer.body)).size).toBe(1);
    });

    it('holds for a burst of checkouts at once', async () => {
      const ip = nextIp();
      await countOrders(ip, limit - 1);
      const carts = await Promise.all(Array.from({ length: 4 }, () => newCart()));
      const answers = await Promise.all(carts.map((cart) => checkout(ip, cart)));
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([201, 429, 429, 429]);
    });

    it('covers an account with an unconfirmed email, not a confirmed one or staff', async () => {
      const ip = nextIp();
      const unconfirmed = await account();
      await countOrders(ip, limit - 1);
      const cod = { paymentMethod: 'cod' } as const;
      expect((await checkout(ip, await newCart(unconfirmed), cod)).statusCode).toBe(201);
      expectOrderLimit(await checkout(ip, await newCart(unconfirmed), cod));
      expectOrderLimit(await checkout(ip, await newCart(unconfirmed), { paymentMethod: 'card' }));

      const confirmed = await account({ emailVerifiedAt: new Date() });
      const staff = await account({ role: 'staff' });
      expect((await checkout(ip, await newCart(confirmed), cod)).statusCode).toBe(201);
      expect((await checkout(ip, await newCart(staff), cod)).statusCode).toBe(201);
      // Nor do they use up the guests' share.
      const other = nextIp();
      await countOrders(other, limit - 1);
      expect((await checkout(other, await newCart(confirmed), cod)).statusCode).toBe(201);
      expect((await checkout(other, await newCart())).statusCode).toBe(201);
    });
  });

  it('refuses the 11th cancel or switch to COD from one IP within a minute', async () => {
    const ip = nextIp();
    const action = (path: 'cancel' | 'switch-to-cod') =>
      app.inject({
        method: 'POST',
        url: `/store/orders/${randomUUID()}/${path}`,
        remoteAddress: ip,
        headers: { 'x-order-token': 'not-a-real-token' },
      });
    // Unknown orders: each is 404, after the limit counted it. Both routes share the limit.
    for (let attempt = 0; attempt < RATE_LIMITS.orderActionsPerIp.limit; attempt += 1) {
      expect((await action(attempt % 2 === 0 ? 'cancel' : 'switch-to-cod')).statusCode).toBe(404);
    }
    expectRateLimited(await action('cancel'));
    expectRateLimited(await action('switch-to-cod'));
  });

  it('refuses the 21st discount code check from one IP within a minute (#293)', async () => {
    const ip = nextIp();
    const check = () =>
      app.inject({
        method: 'POST',
        url: '/store/discount-codes/check',
        remoteAddress: ip,
        payload: { code: 'GUESS-1' },
      });
    // No cart: each is refused as `cart_empty`, after the limit counted it.
    for (let attempt = 0; attempt < RATE_LIMITS.discountChecksPerIp.limit; attempt += 1) {
      expect((await check()).statusCode).toBe(400);
    }
    expectRateLimited(await check());
  });

  it('refuses the 121st request for search suggestions from one IP within a minute (#395)', async () => {
    const ip = nextIp();
    const ask = () =>
      app.inject({
        method: 'GET',
        url: '/store/suggestions?q=lon',
        remoteAddress: ip,
      });
    const allowed = await Promise.all(
      Array.from({ length: RATE_LIMITS.suggestionsPerIp.limit }, ask),
    );
    expect(new Set(allowed.map((response) => response.statusCode))).toEqual(new Set([200]));
    expectRateLimited(await ask());
  });

  it('refuses the 301st search or filter from one IP within a minute, not browsing (#425 N4)', async () => {
    const ip = nextIp();
    const ask = (url: string) => app.inject({ method: 'GET', url, remoteAddress: ip });
    // Lists and counts share the limit.
    const urls = ['/store/products?q=lon', '/store/facets?inStock=true'];
    const allowed = await Promise.all(
      Array.from({ length: RATE_LIMITS.catalogSearchesPerIp.limit }, (_, index) =>
        ask(urls[index % 2] ?? ''),
      ),
    );
    expect(new Set(allowed.map((response) => response.statusCode))).toEqual(new Set([200]));
    for (const url of [...urls, '/store/products?color=blue', '/store/facets?minPrice=100']) {
      expectRateLimited(await ask(url));
    }
    for (const url of ['/store/products?sort=price_asc', '/store/facets']) {
      expect((await ask(url)).statusCode, url).toBe(200);
    }
  });

  it('stores every counter with a TTL', async () => {
    const client = createClient({ url: redis.getConnectionUrl() });
    await client.connect();
    try {
      const keys = await client.keys('ratelimit:*');
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) expect(await client.pTTL(key)).toBeGreaterThan(0);
    } finally {
      client.destroy();
    }
  });

  it('blocks an email from an IP after 10 failed logins, even with the right password', async () => {
    const ip = nextIp();
    const email = nextEmail();
    await register(nextIp(), email);
    for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
      expect((await login(app, ip, email, WRONG)).statusCode).toBe(401);
    }
    expectRateLimited(await login(app, ip, email, PASSWORD));
    // The attacker's IP is blocked; the customer on their own IP is not locked out.
    expect((await login(app, nextIp(), email, PASSWORD)).statusCode).toBe(200);
  });

  it('counts only failed logins, and a success clears them', async () => {
    const ip = nextIp();
    const email = nextEmail();
    await register(nextIp(), email);
    for (let round = 0; round < 2; round += 1) {
      for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit - 1; attempt += 1) {
        expect((await login(app, ip, email, WRONG)).statusCode).toBe(401);
      }
      expect((await login(app, ip, email, PASSWORD)).statusCode).toBe(200);
    }
  });

  it('lets a parallel burst of wrong passwords through only up to the limit', async () => {
    const ip = nextIp();
    const email = nextEmail();
    await register(nextIp(), email);
    // Every attempt takes its slot before the slow password check (#91), so a burst cannot
    // pass the check while earlier failures are still being counted.
    const burst = await Promise.all(Array.from({ length: 30 }, () => login(app, ip, email, WRONG)));
    const statuses = burst.map((response) => response.statusCode);
    expect(statuses.filter((status) => status === 401)).toHaveLength(
      RATE_LIMITS.loginFailuresPerAccount.limit,
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(
      30 - RATE_LIMITS.loginFailuresPerAccount.limit,
    );
    expectRateLimited(await login(app, ip, email, PASSWORD));
  }, 30_000);

  it('gives back the IP slot of a successful login, counting only failures', async () => {
    const ip = nextIp();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await login(app, ip, nextEmail(), WRONG)).statusCode).toBe(401);
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const email = nextEmail();
      await register(nextIp(), email);
      expect((await login(app, ip, email, PASSWORD)).statusCode).toBe(200);
    }
    const client = createClient({ url: redis.getConnectionUrl() });
    await client.connect();
    try {
      expect(await client.get(`ratelimit:${RATE_LIMITS.loginFailuresPerIp.scope}:${ip}`)).toBe('3');
    } finally {
      client.destroy();
    }
  });

  it('blocks an IP after 100 failed logins across many emails', async () => {
    const ip = nextIp();
    for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerIp.limit; attempt += 1) {
      expect((await login(app, ip, nextEmail(), WRONG)).statusCode).toBe(401);
    }
    expectRateLimited(await login(app, ip, nextEmail(), WRONG));
    // A refused attempt creates no email + IP window, so refused attempts cannot fill the
    // in-memory fallback during an outage (#98).
    const refusedEmail = nextEmail();
    expectRateLimited(await login(app, ip, refusedEmail, WRONG));
    const client = createClient({ url: redis.getConnectionUrl() });
    await client.connect();
    try {
      const key = `ratelimit:${RATE_LIMITS.loginFailuresPerAccount.scope}:${loginAccountKey(refusedEmail, ip)}`;
      expect(await client.exists(key)).toBe(0);
    } finally {
      client.destroy();
    }
    // 101 deliberately slow Argon2 checks; slower still when test files run in parallel.
  }, 30_000);

  async function userWithRole(role: 'customer' | 'staff' | 'admin'): Promise<string> {
    const email = nextEmail();
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'User',
      role,
    });
    return email;
  }

  /** The alerts waiting to be emailed about this account (#678). */
  async function guessingAlerts(email: string): Promise<unknown[]> {
    const rows = await database.db
      .select({ payload: outboxEvents.payload, userId: users.id })
      .from(outboxEvents)
      .innerJoin(users, eq(users.id, outboxEvents.aggregateId))
      .where(
        and(eq(users.email, email), eq(outboxEvents.eventType, 'user.staff_password_guessed')),
      );
    for (const { payload, userId } of rows) expect(payload).toEqual({ userId });
    return rows;
  }

  it('warns once about 50 failed logins on a staff account from many IPs, and refuses nobody', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const email = await userWithRole('staff');
      // One failure per IP: no email + IP or IP limit comes near.
      for (
        let attempt = 0;
        attempt < RATE_LIMITS.staffLoginFailuresPerAccount.limit;
        attempt += 1
      ) {
        expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
      }
      expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
      // Nobody can keep the real person out (#423 M9).
      expect((await login(app, nextIp(), email, PASSWORD)).statusCode).toBe(200);
      const alerts = warn.mock.calls.filter(
        ([fields]) =>
          (fields as { event?: string } | undefined)?.event === 'staff_login_failures_across_ips',
      );
      expect(alerts).toHaveLength(1);
      // IDs only: never the email (#88, D3).
      expect(JSON.stringify(alerts)).not.toContain(email);
      expect(await guessingAlerts(email)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  }, 60_000);

  it('warns about admins too, and a successful login neither warns, counts nor clears the count', async () => {
    const email = await userWithRole('admin');
    const limit = RATE_LIMITS.staffLoginFailuresPerAccount.limit;
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const alerts = () =>
        warn.mock.calls.filter(
          ([fields]) =>
            (fields as { event?: string } | undefined)?.event === 'staff_login_failures_across_ips',
        ).length;
      for (let attempt = 0; attempt < limit - 1; attempt += 1) {
        expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect((await login(app, nextIp(), email, PASSWORD)).statusCode).toBe(200);
      }
      // Each of them was the 50th for a moment.
      expect(alerts()).toBe(0);
      expect(await guessingAlerts(email)).toHaveLength(0);
      expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
      expect(alerts()).toBe(1);
      expect(await guessingAlerts(email)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  }, 60_000);

  /** A staff account with this many failed logins, or sign-ins under way, already counted. */
  async function staffWithAttempts(count: number): Promise<{ email: string; id: string }> {
    const email = await userWithRole('staff');
    const [row] = await database.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    if (row === undefined) throw new Error('No such user');
    for (let attempt = 0; attempt < count; attempt += 1) {
      await app.get(RateLimiter).count(RATE_LIMITS.staffLoginFailuresPerAccount, row.id);
    }
    return { email, id: row.id };
  }

  it('sends one alert, whatever slots sign-ins under way take and give back (#686 C3)', async () => {
    const policy = RATE_LIMITS.staffLoginFailuresPerAccount;
    // A sign-in under way is the 50th, so the wrong password is the 51st.
    const { email, id } = await staffWithAttempts(policy.limit);
    expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
    expect(await guessingAlerts(email)).toHaveLength(1);
    // Sign-ins give their slots back, and a wrong password is the 50th again.
    await app.get(RateLimiter).release(policy, id);
    await app.get(RateLimiter).release(policy, id);
    expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
    expect(await guessingAlerts(email)).toHaveLength(1);
  });

  it('answers the same when the alert cannot be saved, and tries it again (#686 C2)', async () => {
    const { email } = await staffWithAttempts(RATE_LIMITS.staffLoginFailuresPerAccount.limit - 1);
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const write = vi.spyOn(app.get(OutboxService), 'write');
    write.mockRejectedValueOnce(new Error('the database is busy'));
    try {
      const refused = await login(app, nextIp(), email, WRONG);
      expect(refused.statusCode).toBe(401);
      expect(refused.json()).toMatchObject({ code: 'invalid_credentials' });
      expect(logged).toHaveBeenCalledOnce();
      expect(await guessingAlerts(email)).toHaveLength(0);
      expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
      expect(await guessingAlerts(email)).toHaveLength(1);
    } finally {
      write.mockRestore();
      logged.mockRestore();
    }
  });

  it('never locks a customer out across IPs, however many logins failed', async () => {
    const email = await userWithRole('customer');
    for (
      let attempt = 0;
      attempt < RATE_LIMITS.staffLoginFailuresPerAccount.limit + 10;
      attempt += 1
    ) {
      expect((await login(app, nextIp(), email, WRONG)).statusCode).toBe(401);
    }
    expect((await login(app, nextIp(), email, PASSWORD)).statusCode).toBe(200);
    expect(await guessingAlerts(email)).toHaveLength(0);
    const client = createClient({ url: redis.getConnectionUrl() });
    await client.connect();
    try {
      // Their account has no cross-IP window at all.
      const [row] = await database.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email));
      expect(
        await client.exists(
          `ratelimit:${RATE_LIMITS.staffLoginFailuresPerAccount.scope}:${row?.id ?? ''}`,
        ),
      ).toBe(0);
    } finally {
      client.destroy();
    }
  }, 60_000);

  it('limits wrong current passwords per user', async () => {
    const session = sessionSchema.parse((await register(nextIp())).json());
    const changePassword = (currentPassword: string) =>
      app.inject({
        method: 'POST',
        url: '/me/password',
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${session.token}` },
        payload: { currentPassword, newPassword: 'a brand new passphrase' },
      });
    for (let attempt = 0; attempt < RATE_LIMITS.passwordChangeFailuresPerUser.limit; attempt += 1) {
      expect((await changePassword(WRONG)).statusCode).toBe(400);
    }
    expectRateLimited(await changePassword(PASSWORD));
  });

  it('lets a parallel burst of wrong current passwords through only up to the limit', async () => {
    const session = sessionSchema.parse((await register(nextIp())).json());
    const burst = await Promise.all(
      Array.from({ length: 30 }, () =>
        app.inject({
          method: 'POST',
          url: '/me/password',
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${session.token}` },
          payload: { currentPassword: WRONG, newPassword: 'a brand new passphrase' },
        }),
      ),
    );
    const statuses = burst.map((response) => response.statusCode);
    expect(statuses.filter((status) => status === 400)).toHaveLength(
      RATE_LIMITS.passwordChangeFailuresPerUser.limit,
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(
      30 - RATE_LIMITS.passwordChangeFailuresPerUser.limit,
    );
  }, 30_000);

  it('limits every IP to 600 requests a minute, health probes excepted', async () => {
    const ip = nextIp();
    for (let request = 0; request < RATE_LIMITS.perIp.limit; request += 1) {
      const response = await app.inject({ method: 'GET', url: '/me', remoteAddress: ip });
      expect(response.statusCode).toBe(401);
    }
    expectRateLimited(await app.inject({ method: 'GET', url: '/me', remoteAddress: ip }));
    expectRateLimited(
      await app.inject({ method: 'GET', url: '/no-such-route', remoteAddress: ip }),
    );
    const probe = await app.inject({ method: 'GET', url: '/health/live', remoteAddress: ip });
    expect(probe.statusCode).toBe(200);
    // Readiness too: the load balancer must never be told "too many requests" (#120).
    const ready = await app.inject({ method: 'GET', url: '/health/ready', remoteAddress: ip });
    expect(ready.statusCode).not.toBe(429);
    const status = await app.inject({ method: 'GET', url: '/health/status', remoteAddress: ip });
    expect(status.statusCode).not.toBe(429);
    // Only the exact probe URLs are exempt; nothing else under /health/ is (#98).
    for (const url of ['/health/ready?x=1', '/health/anything', '/health/live/']) {
      expectRateLimited(await app.inject({ method: 'GET', url, remoteAddress: ip }));
    }
  }, 30_000);

  it('limits an IPv6 client per /64 on every route (#98)', async () => {
    counter += 1;
    const network = `2001:db8:99:${String(counter)}`;
    for (let request = 0; request < RATE_LIMITS.perIp.limit; request += 1) {
      const ip = `${network}::${(request + 1).toString(16)}`;
      const response = await app.inject({ method: 'GET', url: '/me', remoteAddress: ip });
      expect(response.statusCode).toBe(401);
    }
    expectRateLimited(
      await app.inject({ method: 'GET', url: '/me', remoteAddress: `${network}::beef` }),
    );
  }, 30_000);

  it('counts an IPv6 client by its /64, and IPv4 written as IPv6 as IPv4 (#98)', async () => {
    const email = nextEmail();
    // Ten failed logins, each from a different address in the same /64.
    for (let attempt = 1; attempt <= RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
      const ip = `2001:db8:77:${String(counter)}::${attempt.toString(16)}`;
      expect((await login(app, ip, email, WRONG)).statusCode).toBe(401);
    }
    expectRateLimited(await login(app, `2001:db8:77:${String(counter)}::ffff`, email, WRONG));
    // Another /64 is another client.
    expect((await login(app, `2001:db8:78:${String(counter)}::1`, email, WRONG)).statusCode).toBe(
      401,
    );

    const v4 = nextIp();
    const mappedEmail = nextEmail();
    for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
      const ip = attempt % 2 === 0 ? v4 : `::ffff:${v4}`;
      expect((await login(app, ip, mappedEmail, WRONG)).statusCode).toBe(401);
    }
    expectRateLimited(await login(app, v4, mappedEmail, WRONG));
  });

  it('gives a counter that lost its TTL a new one, and never releases below zero', async () => {
    const limiter = app.get(RateLimiter);
    const client = createClient({ url: redis.getConnectionUrl() });
    await client.connect();
    try {
      const lost = `ratelimit:${RATE_LIMITS.perIp.scope}:ttl-lost-${String(counter)}`;
      await client.set(lost, '5');
      expect(await client.pTTL(lost)).toBe(-1);
      await limiter.consume(RATE_LIMITS.perIp, `ttl-lost-${String(counter)}`);
      expect(await client.get(lost)).toBe('6');
      expect(await client.pTTL(lost)).toBeGreaterThan(0);

      // Releasing a window that has already expired must not create a -1 counter, which would
      // have no TTL and give extra attempts.
      const gone = `release-${String(counter)}`;
      await limiter.release(RATE_LIMITS.loginFailuresPerIp, gone);
      expect(await client.exists(`ratelimit:${RATE_LIMITS.loginFailuresPerIp.scope}:${gone}`)).toBe(
        0,
      );
      await limiter.consume(RATE_LIMITS.loginFailuresPerIp, gone);
      await limiter.release(RATE_LIMITS.loginFailuresPerIp, gone);
      await limiter.release(RATE_LIMITS.loginFailuresPerIp, gone);
      expect(await client.get(`ratelimit:${RATE_LIMITS.loginFailuresPerIp.scope}:${gone}`)).toBe(
        '0',
      );
    } finally {
      client.destroy();
    }
  });

  it('ignores X-Forwarded-For unless TRUST_PROXY is set', async () => {
    const ip = nextIp();
    const email = nextEmail();
    for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
      const forged = { 'x-forwarded-for': `203.0.113.${String(attempt)}` };
      expect((await login(app, ip, email, WRONG, forged)).statusCode).toBe(401);
    }
    expectRateLimited(await login(app, ip, email, WRONG, { 'x-forwarded-for': '203.0.113.99' }));
  });

  it('uses the forwarded client IP behind a trusted proxy', async () => {
    const email = nextEmail();
    const first = { 'x-forwarded-for': '198.51.100.1' };
    for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
      expect((await login(proxiedApp, '127.0.0.1', email, WRONG, first)).statusCode).toBe(401);
    }
    expectRateLimited(await login(proxiedApp, '127.0.0.1', email, WRONG, first));
    const other = { 'x-forwarded-for': '198.51.100.2' };
    expect((await login(proxiedApp, '127.0.0.1', email, WRONG, other)).statusCode).toBe(401);
  });

  describe('behind the Next.js servers (#136, ADR 0024)', () => {
    /** Whether the per-IP limit has counted anything for this key. */
    async function perIpCounted(key: string): Promise<boolean> {
      const client = frontendApp.get<RedisClient>(REDIS_CLIENT);
      return (await client.exists(`ratelimit:${RATE_LIMITS.perIp.scope}:${key}`)) === 1;
    }

    /** A call from the peer, with the X-Forwarded-For it sends. */
    function call(peer: string, forwardedFor: string) {
      return frontendApp.inject({
        method: 'GET',
        url: '/me',
        remoteAddress: peer,
        headers: { 'x-forwarded-for': forwardedFor },
      });
    }

    it('gives two customers behind the same Next.js server separate limits', async () => {
      const [first, second] = [nextIp(), nextIp()];
      const signUp = (browser: string) =>
        frontendApp.inject({
          method: 'POST',
          url: '/auth/register',
          remoteAddress: NEXT_JS_SERVER,
          // What clientIpHeaders passes on: the ALB appended the browser after a forged entry.
          headers: { 'x-forwarded-for': `203.0.113.66, ${browser}` },
          payload: {
            email: nextEmail(),
            password: PASSWORD,
            firstName: 'Ліна',
            lastName: 'Мельник',
          },
        });
      for (let attempt = 0; attempt < RATE_LIMITS.registrationsPerIp.limit; attempt += 1) {
        expect((await signUp(first)).statusCode).toBe(201);
      }
      expectRateLimited(await signUp(first));
      expect((await signUp(second)).statusCode).toBe(201);

      expect(await perIpCounted(first)).toBe(true);
      expect(await perIpCounted(second)).toBe(true);
      // Neither the Next.js server nor what the browser wrote is ever the key.
      expect(await perIpCounted(NEXT_JS_SERVER)).toBe(false);
      expect(await perIpCounted('203.0.113.66')).toBe(false);
    });

    it('also finds the browser when an internal ALB sits between Next.js and the API', async () => {
      const browser = nextIp();
      expect((await call(ALB, `${browser}, ${NEXT_JS_SERVER}`)).statusCode).toBe(401);
      expect(await perIpCounted(browser)).toBe(true);
      expect(await perIpCounted(NEXT_JS_SERVER)).toBe(false);
    });

    it('lets no caller outside those subnets choose its IP', async () => {
      const victim = nextIp();
      const attacker = nextIp();
      // Straight to the API, as webhooks come: the header is ignored.
      expect((await call(attacker, victim)).statusCode).toBe(401);
      // Through the public ALB: the ALB appends the attacker after the forged entry.
      expect((await call(ALB, `${victim}, ${attacker}`)).statusCode).toBe(401);
      expect(await perIpCounted(victim)).toBe(false);
      expect(await perIpCounted(attacker)).toBe(true);
    });
  });

  describe('with Redis down', () => {
    beforeAll(async () => {
      // MSW also intercepts Testcontainers' requests to Docker; pause it while Redis stops.
      hibp.close();
      await redis.stop();
      hibp.listen({ onUnhandledFrame: 'error' });
    });

    it('lets ordinary requests through (fails open), past the per-IP limit', async () => {
      const ip = nextIp();
      for (let request = 0; request <= RATE_LIMITS.perIp.limit + 10; request += 1) {
        const response = await app.inject({ method: 'GET', url: '/me', remoteAddress: ip });
        expect(response.statusCode).toBe(401);
      }
    }, 30_000);

    it('still limits failed logins, counting in memory, parallel bursts included', async () => {
      const ip = nextIp();
      const email = nextEmail();
      for (let attempt = 0; attempt < RATE_LIMITS.loginFailuresPerAccount.limit; attempt += 1) {
        expect((await login(app, ip, email, WRONG)).statusCode).toBe(401);
      }
      expectRateLimited(await login(app, ip, email, WRONG));

      const burstIp = nextIp();
      const burstEmail = nextEmail();
      const burst = await Promise.all(
        Array.from({ length: 20 }, () => login(app, burstIp, burstEmail, WRONG)),
      );
      expect(burst.filter((response) => response.statusCode === 401)).toHaveLength(
        RATE_LIMITS.loginFailuresPerAccount.limit,
      );
    }, 30_000);

    it('still sends one confirmation email a minute, counting in memory (#484 Y2)', async () => {
      const session = sessionSchema.parse((await register(nextIp())).json());
      const resend = () =>
        app.inject({
          method: 'POST',
          url: '/me/email-verification',
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${session.token}` },
        });
      expect((await resend()).statusCode).toBe(204);
      expectRateLimited(await resend());
    });

    it('still limits password reset emails to one address, counting in memory (TO12 of #427)', async () => {
      const email = nextEmail();
      const ask = () =>
        app.inject({
          method: 'POST',
          url: '/auth/password-reset/request',
          remoteAddress: nextIp(),
          payload: { email },
        });
      for (let sent = 0; sent < RATE_LIMITS.passwordResetsPerEmail.limit; sent += 1) {
        expect((await ask()).statusCode).toBeLessThan(300);
      }
      expectRateLimited(await ask());
    });

    it('keeps checkout working: orders without a confirmed email are not limited', async () => {
      const ip = nextIp();
      for (let order = 0; order <= RATE_LIMITS.unconfirmedOrdersPerIp.limit; order += 1) {
        expect((await checkout(ip, await newCart())).statusCode).toBe(201);
      }
    }, 30_000);

    it('still limits wrong current passwords, counting in memory (#91)', async () => {
      // Signed up before Redis stopped would be cleaner, but sign-ups fail open: fine here.
      const session = sessionSchema.parse((await register(nextIp())).json());
      const changePassword = () =>
        app.inject({
          method: 'POST',
          url: '/me/password',
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${session.token}` },
          payload: { currentPassword: WRONG, newPassword: 'a brand new passphrase' },
        });
      for (
        let attempt = 0;
        attempt < RATE_LIMITS.passwordChangeFailuresPerUser.limit;
        attempt += 1
      ) {
        expect((await changePassword()).statusCode).toBe(400);
      }
      expectRateLimited(await changePassword());
    });
  });
});
