import { randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  cartSchema,
  MAX_CART_SAMPLES,
  problemDetailsSchema,
  sessionSchema,
  userSchema,
  variantStockSchema,
} from '@shop/contracts';
import type { AdminProduct, Cart } from '@shop/contracts';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { CART_CLEANUP_BATCH, CartCleanupJob } from '../../src/cart/cart-cleanup.job.js';
import { hashCartToken, newCartToken } from '../../src/cart/cart-token.js';
import { cartItems, carts } from '../../src/cart/cart.schema.js';
import { productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters, whileRowsLocked } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

type Who = { token: string } | { cart: string } | Record<string, never>;

describe('carts (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: string;
  let categoryId: string;
  let counter = 0;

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
    const category = await admin('POST', '/admin/categories', {
      name: { uk: 'Кошик', en: 'Cart' },
      slug: 'cart-tests',
      parentId: null,
    });
    categoryId = adminCategorySchema.parse(category.json()).id;
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  /** A user with this role, signed in; returns the session token. */
  async function signIn(role: 'customer' | 'staff'): Promise<string> {
    const email = `${unique(role)}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'User',
      role,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  function admin(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    return app.inject({ method, url, headers: { authorization: `Bearer ${staff}` }, payload });
  }

  /** An active product with `variants` variants, each with `stock` units and `price` kopiykas. */
  async function product(
    options: { variants?: number; stock?: number; price?: number } = {},
  ): Promise<AdminProduct> {
    const response = await admin('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Товар'), en: unique('Product') },
      status: 'active',
      variants: Array.from({ length: options.variants ?? 1 }, (_, index) => ({
        sku: unique('SKU'),
        price: { amount: options.price ?? 1_000, currency: 'UAH' },
        attributes: { option: String(index) },
      })),
    });
    const created = adminProductSchema.parse(response.json());
    for (const variant of created.variants) {
      await setStock(variant.id, options.stock ?? 10);
    }
    return created;
  }

  async function setStock(variantId: string, onHand: number) {
    const { version } = variantStockSchema.parse(
      (await admin('GET', `/admin/variants/${variantId}/stock`)).json(),
    );
    const response = await admin('PUT', `/admin/variants/${variantId}/stock`, {
      available: onHand,
      version,
      reason: 'count',
    });
    expect(response.statusCode).toBe(200);
  }

  function firstVariant(created: AdminProduct): string {
    const variant = created.variants[0];
    if (variant === undefined) throw new Error('Product without variants');
    return variant.id;
  }

  function headers(who: Who): Record<string, string> {
    if ('token' in who) return { authorization: `Bearer ${who.token}` };
    if ('cart' in who) return { 'x-cart-token': who.cart };
    return {};
  }

  async function call(
    who: Who,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    const options = { method, url, headers: headers(who) };
    return payload === undefined ? app.inject(options) : app.inject({ ...options, payload });
  }

  async function cartOf(who: Who, locale = 'uk'): Promise<Cart> {
    const response = await call(who, 'GET', `/store/cart?locale=${locale}`);
    expect(response.statusCode).toBe(200);
    return cartSchema.parse(response.json());
  }

  async function add(who: Who, variantId: string, quantity: number) {
    return call(who, 'POST', '/store/cart/items', { variantId, quantity });
  }

  /** Adds as a new guest and returns the guest's token. */
  async function newGuest(variantId: string, quantity = 1): Promise<string> {
    const response = await add({}, variantId, quantity);
    expect(response.statusCode).toBe(200);
    const token = cartSchema.parse(response.json()).cartToken;
    if (token === undefined) throw new Error('No cart token for a new guest');
    return token;
  }

  function problemCode(response: { json: () => unknown }): string {
    return problemDetailsSchema.parse(response.json()).code;
  }

  describe('guests', () => {
    it('get an empty cart without creating one', async () => {
      const before = await database.db.select().from(carts);
      expect(await cartOf({})).toEqual({ lines: [], subtotal: { amount: 0, currency: 'UAH' } });
      expect(await database.db.select().from(carts)).toEqual(before);
    });

    it('get a cart and its token, once, on their first add; only the hash is stored', async () => {
      const variantId = firstVariant(await product({ price: 2_500 }));

      const response = await add({}, variantId, 2);

      expect(response.statusCode).toBe(200);
      const cart = cartSchema.parse(response.json());
      expect(cart.cartToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(cart.lines).toMatchObject([
        {
          variantId,
          quantity: 2,
          unitPrice: { amount: 2_500 },
          lineTotal: { amount: 5_000 },
          status: 'ok',
        },
      ]);
      expect(cart.subtotal).toEqual({ amount: 5_000, currency: 'UAH' });
      const token = cart.cartToken ?? '';
      const [row] = await database.db
        .select({ hash: carts.guestTokenHash })
        .from(carts)
        .where(eq(carts.guestTokenHash, hashCartToken(token)));
      expect(row?.hash).toBe(hashCartToken(token));
      expect(row?.hash).not.toBe(token);

      const again = await cartOf({ cart: token });
      expect(again.cartToken).toBeUndefined();
      expect(again.lines).toHaveLength(1);
    });

    it('add up the quantity when adding a variant again', async () => {
      const variantId = firstVariant(await product());
      const token = await newGuest(variantId, 2);

      const response = await add({ cart: token }, variantId, 3);

      expect(response.statusCode).toBe(200);
      const cart = cartSchema.parse(response.json());
      expect(cart.cartToken).toBeUndefined();
      expect(cart.lines.map((line) => line.quantity)).toEqual([5]);
    });

    it('see only their own cart', async () => {
      const a = firstVariant(await product());
      const b = firstVariant(await product());
      const guestA = await newGuest(a);
      const guestB = await newGuest(b);

      expect((await cartOf({ cart: guestA })).lines.map((line) => line.variantId)).toEqual([a]);
      expect((await cartOf({ cart: guestB })).lines.map((line) => line.variantId)).toEqual([b]);
      // B cannot change or remove A's line: it is not in B's cart.
      expect(
        (await call({ cart: guestB }, 'PATCH', `/store/cart/items/${a}`, { quantity: 1 }))
          .statusCode,
      ).toBe(404);
      expect((await call({ cart: guestB }, 'DELETE', `/store/cart/items/${a}`)).statusCode).toBe(
        404,
      );
      expect((await cartOf({ cart: guestA })).lines).toHaveLength(1);
    });

    it('get an empty cart for a forged, malformed or expired token', async () => {
      const variantId = firstVariant(await product());
      const expired = await newGuest(variantId);
      await database.db
        .update(carts)
        .set({ expiresAt: sql`now() - interval '1 minute'` })
        .where(eq(carts.guestTokenHash, hashCartToken(expired)));

      for (const token of [randomBytes(32).toString('base64url'), 'not-a-token', expired]) {
        expect((await cartOf({ cart: token })).lines).toEqual([]);
      }
    });

    it('get a new cart and token when adding with an expired token', async () => {
      const variantId = firstVariant(await product());
      const expired = await newGuest(variantId);
      await database.db
        .update(carts)
        .set({ expiresAt: sql`now() - interval '1 minute'` })
        .where(eq(carts.guestTokenHash, hashCartToken(expired)));

      const cart = cartSchema.parse((await add({ cart: expired }, variantId, 1)).json());

      expect(cart.cartToken).toBeDefined();
      expect(cart.cartToken).not.toBe(expired);
      expect(cart.lines.map((line) => line.quantity)).toEqual([1]);
    });

    it('keep a guest cart 30 more days after each change', async () => {
      const variantId = firstVariant(await product());
      const token = await newGuest(variantId);
      await database.db
        .update(carts)
        .set({ expiresAt: sql`now() + interval '1 day'` })
        .where(eq(carts.guestTokenHash, hashCartToken(token)));

      await add({ cart: token }, variantId, 1);

      const [row] = await database.db
        .select({ expiresAt: carts.expiresAt })
        .from(carts)
        .where(eq(carts.guestTokenHash, hashCartToken(token)));
      const days = ((row?.expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
    });
  });

  describe('signed-in customers', () => {
    it('have one cart that follows the session, and never see another customer’s', async () => {
      const variantId = firstVariant(await product());
      const alice = await signIn('customer');
      const bob = await signIn('customer');

      const response = await add({ token: alice }, variantId, 2);

      expect(cartSchema.parse(response.json()).cartToken).toBeUndefined();
      expect((await cartOf({ token: alice })).lines.map((line) => line.quantity)).toEqual([2]);
      expect((await cartOf({ token: bob })).lines).toEqual([]);
      expect(
        (await call({ token: bob }, 'PATCH', `/store/cart/items/${variantId}`, { quantity: 1 }))
          .statusCode,
      ).toBe(404);
      expect(
        (await call({ token: bob }, 'DELETE', `/store/cart/items/${variantId}`)).statusCode,
      ).toBe(404);
    });

    it('use their own cart even when a guest token is sent too', async () => {
      const variantId = firstVariant(await product());
      const guest = await newGuest(variantId, 3);
      const carol = await signIn('customer');

      const response = await app.inject({
        method: 'GET',
        url: '/store/cart',
        headers: { authorization: `Bearer ${carol}`, 'x-cart-token': guest },
      });

      expect(cartSchema.parse(response.json()).lines).toEqual([]);
    });

    it('never change a guest’s cart through its token: the session’s cart is used', async () => {
      const guestVariant = firstVariant(await product());
      const other = firstVariant(await product());
      const guest = await newGuest(guestVariant, 3);
      const mia = await signIn('customer');
      const both = { authorization: `Bearer ${mia}`, 'x-cart-token': guest };

      const changed = await app.inject({
        method: 'PATCH',
        url: `/store/cart/items/${guestVariant}`,
        headers: both,
        payload: { quantity: 1 },
      });
      const removed = await app.inject({
        method: 'DELETE',
        url: `/store/cart/items/${guestVariant}`,
        headers: both,
      });
      const added = await app.inject({
        method: 'POST',
        url: '/store/cart/items',
        headers: both,
        payload: { variantId: other, quantity: 1 },
      });

      expect(changed.statusCode).toBe(404);
      expect(removed.statusCode).toBe(404);
      expect(added.statusCode).toBe(200);
      expect((await cartOf({ token: mia })).lines.map((line) => line.variantId)).toEqual([other]);
      expect(
        (await cartOf({ cart: guest })).lines.map((line) => [line.variantId, line.quantity]),
      ).toEqual([[guestVariant, 3]]);
    });

    it('keep their cart out of a guest’s reach, with or without a guest token', async () => {
      const variantId = firstVariant(await product());
      const nina = await signIn('customer');
      await add({ token: nina }, variantId, 2);
      const guest = await newGuest(firstVariant(await product()));

      const callers: Who[] = [{}, { cart: guest }];
      for (const who of callers) {
        expect(
          (await call(who, 'PATCH', `/store/cart/items/${variantId}`, { quantity: 1 })).statusCode,
        ).toBe(404);
        expect((await call(who, 'DELETE', `/store/cart/items/${variantId}`)).statusCode).toBe(404);
      }
      expect((await cartOf({ token: nina })).lines.map((line) => line.quantity)).toEqual([2]);
    });

    it('get one cart when their first two adds arrive at once', async () => {
      const a = firstVariant(await product());
      const dave = await signIn('customer');

      const responses = await Promise.all([add({ token: dave }, a, 1), add({ token: dave }, a, 1)]);

      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect((await cartOf({ token: dave })).lines.map((line) => line.quantity)).toEqual([2]);
    });
  });

  describe('limits and stock', () => {
    it('refuses raising a line of an item taken off sale, but lets it be lowered (#182 H10)', async () => {
      const created = await product({ stock: 10 });
      const variantId = firstVariant(created);
      const guest = await newGuest(variantId, 2);
      const offSale = await admin('PATCH', `/admin/products/${created.id}`, {
        version: created.version,
        status: 'archived',
      });
      expect(offSale.statusCode).toBe(200);

      const raised = await call({ cart: guest }, 'PATCH', `/store/cart/items/${variantId}`, {
        quantity: 3,
      });
      const lowered = await call({ cart: guest }, 'PATCH', `/store/cart/items/${variantId}`, {
        quantity: 1,
      });

      expect(raised.statusCode).toBe(404);
      expect(problemCode(raised)).toBe('not_found');
      expect(lowered.statusCode).toBe(200);
    });

    it('refuses more than 99 of one item, even across adds', async () => {
      const variantId = firstVariant(await product({ stock: 500 }));
      const token = await newGuest(variantId, 60);

      const over = await add({ cart: token }, variantId, 40);

      expect(over.statusCode).toBe(400);
      expect(problemCode(over)).toBe('cart_limit');
      expect((await add({ cart: token }, variantId, 100)).statusCode).toBe(400);
      expect((await cartOf({ cart: token })).lines.map((line) => line.quantity)).toEqual([60]);
    });

    it('holds the limit when two adds race', async () => {
      const variantId = firstVariant(await product({ stock: 500 }));
      const token = await newGuest(variantId, 1);

      const responses = await Promise.all([
        add({ cart: token }, variantId, 60),
        add({ cart: token }, variantId, 60),
      ]);

      expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 400]);
      expect((await cartOf({ cart: token })).lines.map((line) => line.quantity)).toEqual([61]);
    });

    // About 100 HTTP calls to build the cart: slow under a full parallel run.
    it('refuses a 51st different item', { timeout: 90_000 }, async () => {
      const many = await product({ variants: 51, stock: 1 });
      const ids = many.variants.map((variant) => variant.id);
      const token = await newGuest(ids[0] ?? '', 1);
      for (const id of ids.slice(1, 50)) {
        expect((await add({ cart: token }, id, 1)).statusCode).toBe(200);
      }

      const over = await add({ cart: token }, ids[50] ?? '', 1);

      expect(over.statusCode).toBe(400);
      expect(problemCode(over)).toBe('cart_limit');
      expect((await cartOf({ cart: token })).lines).toHaveLength(50);
    });

    it('refuses more than is in stock, without saying how many are', async () => {
      const variantId = firstVariant(await product({ stock: 3 }));

      const response = await add({}, variantId, 4);

      expect(response.statusCode).toBe(409);
      const body = problemDetailsSchema.parse(response.json());
      expect(body.code).toBe('insufficient_stock');
      // Customers never see stock counts (#80).
      expect(JSON.stringify(body)).not.toMatch(/\b3\b|available/);
    });

    it('refuses raising a quantity past the stock, but allows lowering a short line', async () => {
      const variantId = firstVariant(await product({ stock: 5 }));
      const token = await newGuest(variantId, 4);

      const raise = await call({ cart: token }, 'PATCH', `/store/cart/items/${variantId}`, {
        quantity: 6,
      });
      expect(raise.statusCode).toBe(409);

      await setStock(variantId, 1);
      const lower = await call({ cart: token }, 'PATCH', `/store/cart/items/${variantId}`, {
        quantity: 2,
      });
      expect(lower.statusCode).toBe(200);
      expect(cartSchema.parse(lower.json()).lines).toMatchObject([
        { quantity: 2, status: 'insufficient_stock' },
      ]);
    });

    it('refuses an unknown variant and one not on sale', async () => {
      const archived = await product();
      await admin('PATCH', `/admin/products/${archived.id}`, {
        version: archived.version,
        status: 'archived',
      });

      for (const variantId of [firstVariant(archived), '0193b1c0-0000-7000-8000-000000000000']) {
        const response = await add({}, variantId, 1);
        expect(response.statusCode).toBe(404);
        expect(problemCode(response)).toBe('not_found');
      }
    });

    it('refuses a deleted variant of a product still on sale (#182 TH2)', async () => {
      const created = await product({ variants: 2 });
      const [gone, kept] = created.variants;
      await database.db
        .update(productVariants)
        .set({ deletedAt: new Date() })
        .where(eq(productVariants.id, gone?.id ?? ''));

      const refused = await add({}, gone?.id ?? '', 1);
      expect(refused.statusCode).toBe(404);
      expect((await add({}, kept?.id ?? '', 1)).statusCode).toBe(200);
    });

    it('checks stock against what the line will hold, not just this add (#182 TH6)', async () => {
      const variantId = firstVariant(await product({ stock: 5 }));
      const guest = await newGuest(variantId, 3);

      const more = await add({ cart: guest }, variantId, 3);

      expect(more.statusCode).toBe(409);
      expect(problemCode(more)).toBe('insufficient_stock');
      expect((await add({ cart: guest }, variantId, 2)).statusCode).toBe(200);
    });

    it('allows exactly 99 of one item in a cart, not 100 (#182 TH7)', async () => {
      const variantId = firstVariant(await product({ stock: 200 }));
      const guest = await newGuest(variantId, 98);

      expect((await add({ cart: guest }, variantId, 1)).statusCode).toBe(200);
      const over = await add({ cart: guest }, variantId, 1);
      expect(over.statusCode).toBe(400);
      expect(problemCode(over)).toBe('cart_limit');
    });
  });

  // Each change holds a database connection for its transaction. One that also waited for a second
  // connection would block itself and every other request once the pool (10) was used up (#425 N1).
  describe('more changes at once than the pool has connections', () => {
    const AT_ONCE = 12;

    /** Guests with a cart each, holding `quantity` of the variant; their tokens. */
    async function guests(variantId: string, quantity: number): Promise<string[]> {
      const tokens = Array.from({ length: AT_ONCE }, () => newCartToken());
      const rows = await database.db
        .insert(carts)
        .values(
          tokens.map((token) => ({
            guestTokenHash: hashCartToken(token),
            expiresAt: sql`now() + interval '1 day'`,
          })),
        )
        .returning({ id: carts.id });
      await database.db
        .insert(cartItems)
        .values(rows.map(({ id }) => ({ cartId: id, variantId, quantity })));
      return tokens;
    }

    /**
     * Runs the changes truly at once: every cart is locked until the pool's ten connections all
     * wait for one, each inside its transaction.
     */
    async function atOnce<T>(start: () => Promise<T>[]): Promise<T[]> {
      const locked = gate();
      const release = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx.select({ id: carts.id }).from(carts).for('update');
        locked.open();
        await release.opened;
      });
      await locked.opened;
      const running = Promise.all(start());
      try {
        await waitForLockWaiters(database.db, 10);
      } finally {
        release.open();
        await holder;
      }
      return running;
    }

    async function statuses(start: () => Promise<{ statusCode: number }>[]): Promise<number[]> {
      return (await atOnce(start)).map((response) => response.statusCode);
    }

    const allOk = Array.from({ length: AT_ONCE }, () => 200);

    it('adds an item for each', async () => {
      const inCart = firstVariant(await product());
      const added = firstVariant(await product());
      const tokens = await guests(inCart, 1);

      expect(await statuses(() => tokens.map((cart) => add({ cart }, added, 2)))).toEqual(allOk);
    });

    it('raises a quantity for each', async () => {
      const variantId = firstVariant(await product());
      const tokens = await guests(variantId, 1);

      expect(
        await statuses(() =>
          tokens.map((cart) =>
            call({ cart }, 'PATCH', `/store/cart/items/${variantId}`, { quantity: 3 }),
          ),
        ),
      ).toEqual(allOk);
    });

    it('adds a sample for each', async () => {
      const inCart = firstVariant(await product());
      const fabric = adminProductSchema.parse(
        (
          await admin('POST', '/admin/products', {
            categoryId,
            name: { uk: unique('Тканина'), en: unique('Fabric') },
            status: 'active',
            samplePrice: { amount: 2_500, currency: 'UAH' },
            variants: [
              {
                measure: 'length',
                sku: unique('FAB'),
                pricePerMetre: { amount: 50_000, currency: 'UAH' },
              },
            ],
          })
        ).json(),
      );
      const variantId = firstVariant(fabric);
      await setStock(variantId, 100);
      const tokens = await guests(inCart, 1);

      expect(
        await statuses(() =>
          tokens.map((cart) => call({ cart }, 'POST', '/store/cart/samples', { variantId })),
        ),
      ).toEqual(allOk);
    });

    it('merges a guest cart for each, bringing pieces back to 99', async () => {
      const variantId = firstVariant(await product());
      const tokens = await guests(variantId, 60);
      const customers = await Promise.all(tokens.map(() => signIn('customer')));
      const owners = await database.db
        .select({ id: users.id })
        .from(users)
        .orderBy(desc(users.id))
        .limit(AT_ONCE);
      const own = await database.db
        .insert(carts)
        .values(owners.map(({ id }) => ({ userId: id })))
        .returning({ id: carts.id });
      await database.db
        .insert(cartItems)
        .values(own.map(({ id }) => ({ cartId: id, variantId, quantity: 60 })));

      const merged = await atOnce(() =>
        customers.map((token, index) =>
          app.inject({
            method: 'POST',
            url: '/me/cart/merge',
            headers: { authorization: `Bearer ${token}`, 'x-cart-token': tokens[index] ?? '' },
          }),
        ),
      );

      expect(merged.map((response) => response.statusCode)).toEqual(allOk);
      expect(
        merged.map((response) => cartSchema.parse(response.json()).lines[0]?.quantity),
      ).toEqual(Array.from({ length: AT_ONCE }, () => 99));
    });
  });

  describe('reading a cart', () => {
    it('flags lines that ran short or went off sale and leaves them out of the subtotal', async () => {
      const short = await product({ stock: 5, price: 1_000 });
      const gone = await product({ stock: 5, price: 2_000 });
      const fine = await product({ stock: 5, price: 3_000 });
      const token = await newGuest(firstVariant(short), 3);
      await add({ cart: token }, firstVariant(gone), 1);
      await add({ cart: token }, firstVariant(fine), 2);

      await setStock(firstVariant(short), 2);
      await admin('PATCH', `/admin/products/${gone.id}`, {
        version: gone.version,
        status: 'archived',
      });

      const cart = await cartOf({ cart: token });
      expect(cart.lines.map((line) => line.status)).toEqual([
        'insufficient_stock',
        'unavailable',
        'ok',
      ]);
      expect(cart.subtotal).toEqual({ amount: 6_000, currency: 'UAH' });
    });

    it('always shows the catalog’s current price', async () => {
      const created = await product({ price: 1_000 });
      const variant = created.variants[0];
      if (variant === undefined) throw new Error('No variant');
      const token = await newGuest(variant.id, 2);

      await admin('PATCH', `/admin/variants/${variant.id}`, {
        version: variant.version,
        price: { amount: 1_500, currency: 'UAH' },
      });

      const cart = await cartOf({ cart: token });
      expect(cart.lines).toMatchObject([
        { unitPrice: { amount: 1_500 }, lineTotal: { amount: 3_000 } },
      ]);
      expect(cart.subtotal.amount).toBe(3_000);
    });

    it('names products in the requested language', async () => {
      const created = await product();
      const token = await newGuest(firstVariant(created));

      const [uk] = (await cartOf({ cart: token }, 'uk')).lines;
      const [en] = (await cartOf({ cart: token }, 'en')).lines;
      expect(uk?.name).toMatch(/^Товар-/);
      expect(en?.name).toMatch(/^Product-/);
    });

    it('removes a line, and answers 404 for one not in the cart', async () => {
      const a = firstVariant(await product());
      const b = firstVariant(await product());
      const token = await newGuest(a);
      await add({ cart: token }, b, 1);

      const removed = await call({ cart: token }, 'DELETE', `/store/cart/items/${a}`);

      expect(removed.statusCode).toBe(200);
      expect(cartSchema.parse(removed.json()).lines.map((line) => line.variantId)).toEqual([b]);
      expect((await call({ cart: token }, 'DELETE', `/store/cart/items/${a}`)).statusCode).toBe(
        404,
      );
    });
  });

  describe('merging a guest cart on sign-in', () => {
    function merge(session: string | undefined, guestToken?: string) {
      return app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: {
          ...(session === undefined ? {} : { authorization: `Bearer ${session}` }),
          ...(guestToken === undefined ? {} : { 'x-cart-token': guestToken }),
        },
      });
    }

    async function merged(session: string, guestToken?: string): Promise<Cart> {
      const response = await merge(session, guestToken);
      expect(response.statusCode).toBe(200);
      return cartSchema.parse(response.json());
    }

    const quantities = (cart: Cart) =>
      Object.fromEntries(cart.lines.map((line) => [line.variantId, line.quantity]));

    it('gives a customer without a cart the guest’s lines, and ends the guest cart', async () => {
      const a = firstVariant(await product());
      const b = firstVariant(await product());
      const guest = await newGuest(a, 2);
      await add({ cart: guest }, b, 3);
      const frank = await signIn('customer');

      const cart = await merged(frank, guest);

      expect(cart.lines.map((line) => [line.variantId, line.quantity])).toEqual([
        [a, 2],
        [b, 3],
      ]);
      expect(cart.cartToken).toBeUndefined();
      expect((await cartOf({ token: frank })).lines).toHaveLength(2);
      // The guest token now finds nothing.
      expect((await cartOf({ cart: guest })).lines).toEqual([]);
      expect(
        await database.db
          .select()
          .from(carts)
          .where(eq(carts.guestTokenHash, hashCartToken(guest))),
      ).toEqual([]);
    });

    it('adds up a variant in both carts, to at most 99, after the customer’s lines', async () => {
      const shared = firstVariant(await product({ stock: 500 }));
      const own = firstVariant(await product());
      const guestOnly = firstVariant(await product());
      const grace = await signIn('customer');
      await add({ token: grace }, own, 1);
      await add({ token: grace }, shared, 50);
      const guest = await newGuest(shared, 60);
      await add({ cart: guest }, guestOnly, 4);

      const cart = await merged(grace, guest);

      expect(cart.lines.map((line) => line.variantId)).toEqual([own, shared, guestOnly]);
      expect(quantities(cart)).toEqual({ [own]: 1, [shared]: 99, [guestOnly]: 4 });
    });

    // About 150 HTTP calls to build both carts: slow under a full parallel run.
    it(
      'keeps every line past 50, then refuses new variants until under 50',
      { timeout: 90_000 },
      async () => {
        const many = await product({ variants: 60, stock: 1 });
        const ids = many.variants.map((variant) => variant.id);
        const henry = await signIn('customer');
        for (const id of ids.slice(0, 30)) await add({ token: henry }, id, 1);
        const guest = await newGuest(ids[30] ?? '', 1);
        for (const id of ids.slice(31, 60)) await add({ cart: guest }, id, 1);
        const another = firstVariant(await product());

        const cart = await merged(henry, guest);

        expect(cart.lines).toHaveLength(60);
        const refused = await add({ token: henry }, another, 1);
        expect(refused.statusCode).toBe(400);
        expect(problemCode(refused)).toBe('cart_limit');
        // Lines already in the cart can still change, or be removed.
        const first = ids[0] ?? '';
        expect(
          (await call({ token: henry }, 'PATCH', `/store/cart/items/${first}`, { quantity: 1 }))
            .statusCode,
        ).toBe(200);
        for (const id of ids.slice(0, 11)) {
          expect(
            (await call({ token: henry }, 'DELETE', `/store/cart/items/${id}`)).statusCode,
          ).toBe(200);
        }
        expect((await add({ token: henry }, another, 1)).statusCode).toBe(200);
      },
    );

    it('changes nothing without a valid guest cart, and creates no cart', async () => {
      const variantId = firstVariant(await product());
      const ivy = await signIn('customer');
      const jack = await signIn('customer');
      await add({ token: ivy }, variantId, 2);
      const expired = await newGuest(variantId, 5);
      await database.db
        .update(carts)
        .set({ expiresAt: sql`now() - interval '1 minute'` })
        .where(eq(carts.guestTokenHash, hashCartToken(expired)));

      for (const token of [undefined, randomBytes(32).toString('base64url'), 'nope', expired]) {
        expect(quantities(await merged(ivy, token))).toEqual({ [variantId]: 2 });
      }
      expect((await merged(jack)).lines).toEqual([]);
      expect(
        await database.db
          .select()
          .from(carts)
          .where(eq(carts.userId, await userIdOf(jack))),
      ).toEqual([]);
    });

    it('gives a guest cart to one customer only; another with the same token gets nothing', async () => {
      const guestVariant = firstVariant(await product());
      const ownVariant = firstVariant(await product());
      const guest = await newGuest(guestVariant, 2);
      const olga = await signIn('customer');
      const pavlo = await signIn('customer');
      await add({ token: pavlo }, ownVariant, 1);

      expect(quantities(await merged(olga, guest))).toEqual({ [guestVariant]: 2 });
      // The token is spent: replayed by another customer it neither moves Olga's lines nor
      // touches Pavlo's own cart.
      expect(quantities(await merged(pavlo, guest))).toEqual({ [ownVariant]: 1 });
      expect(quantities(await cartOf({ token: olga }))).toEqual({ [guestVariant]: 2 });
      expect(quantities(await cartOf({ token: pavlo }))).toEqual({ [ownVariant]: 1 });
    });

    it('needs a session', async () => {
      const guest = await newGuest(firstVariant(await product()));
      const response = await merge(undefined, guest);
      expect(response.statusCode).toBe(401);
      expect((await cartOf({ cart: guest })).lines).toHaveLength(1);
    });

    it('merges once when two merges with the same token arrive at once', async () => {
      const variantId = firstVariant(await product({ stock: 50 }));
      const kate = await signIn('customer');
      await add({ token: kate }, variantId, 1);
      const guest = await newGuest(variantId, 3);

      const responses = await Promise.all([merge(kate, guest), merge(kate, guest)]);

      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect(quantities(await cartOf({ token: kate }))).toEqual({ [variantId]: 4 });
    });

    /** The user behind a session token, read through `GET /me`. */
    async function userIdOf(session: string): Promise<string> {
      const me = await app.inject({
        method: 'GET',
        url: '/me',
        headers: { authorization: `Bearer ${session}` },
      });
      return userSchema.parse(me.json()).id;
    }
  });

  describe('fabric samples (ADR 0034)', () => {
    /** An active fabric with `colours` variants and, unless null, a sample price. */
    async function fabric(
      options: { colours?: number; samplePrice?: number | null; stock?: number } = {},
    ): Promise<AdminProduct> {
      const samplePrice = options.samplePrice === undefined ? 2_500 : options.samplePrice;
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон') },
        status: 'active',
        samplePrice: samplePrice === null ? null : { amount: samplePrice, currency: 'UAH' },
        variants: Array.from({ length: options.colours ?? 1 }, (_, index) => ({
          measure: 'length',
          sku: unique('SMP'),
          pricePerMetre: { amount: 24_550, currency: 'UAH' },
          attributes: { color: String(index) },
        })),
      });
      expect(response.statusCode).toBe(201);
      const created = adminProductSchema.parse(response.json());
      for (const variant of created.variants) await setStock(variant.id, options.stock ?? 100);
      return created;
    }

    function addSample(who: Who, variantId: string) {
      return call(who, 'POST', '/store/cart/samples', { variantId });
    }

    function removeSample(who: Who, variantId: string) {
      return call(who, 'DELETE', `/store/cart/samples/${variantId}`);
    }

    /** `[kind, quantity, status]` of each line. */
    function shape(cart: Cart) {
      return cart.lines.map((line) => [line.kind, line.quantity, line.status]);
    }

    it('starts a guest’s cart, as one piece at the product’s sample price', async () => {
      const variantId = firstVariant(await fabric());

      const response = await addSample({}, variantId);

      expect(response.statusCode).toBe(200);
      const cart = cartSchema.parse(response.json());
      expect(cart.cartToken).toBeDefined();
      expect(cart.lines).toMatchObject([
        {
          kind: 'sample',
          variantId,
          quantity: 1,
          measure: 'piece',
          minQuantity: 1,
          quantityStep: 1,
          unitPrice: { amount: 2_500, currency: 'UAH' },
          pricePerMetre: null,
          lineTotal: { amount: 2_500, currency: 'UAH' },
          status: 'ok',
        },
      ]);
      expect(cart.subtotal).toEqual({ amount: 2_500, currency: 'UAH' });
    });

    it('stays one sample when added again, also at the same moment', async () => {
      const variantId = firstVariant(await fabric());
      const customer = { token: await signIn('customer') };

      const responses = await Promise.all([
        addSample(customer, variantId),
        addSample(customer, variantId),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect(shape(await cartOf(customer))).toEqual([['sample', 1, 'ok']]);
    });

    it('sits beside a length of the same colour; each is changed and removed alone', async () => {
      const variantId = firstVariant(await fabric());
      const guest = { cart: await newGuest(variantId, 10) };
      expect((await addSample(guest, variantId)).statusCode).toBe(200);

      await call(guest, 'PATCH', `/store/cart/items/${variantId}`, { quantity: 13 });
      const both = await cartOf(guest);
      expect(shape(both)).toEqual([
        ['product', 13, 'ok'],
        ['sample', 1, 'ok'],
      ]);
      expect(both.subtotal.amount).toBe(13 * 2_455 + 2_500);

      expect((await call(guest, 'DELETE', `/store/cart/items/${variantId}`)).statusCode).toBe(200);
      expect(shape(await cartOf(guest))).toEqual([['sample', 1, 'ok']]);
      // The item routes do not reach a sample, nor the sample route a product line.
      for (const response of [
        await call(guest, 'PATCH', `/store/cart/items/${variantId}`, { quantity: 5 }),
        await call(guest, 'DELETE', `/store/cart/items/${variantId}`),
      ]) {
        expect(response.statusCode).toBe(404);
      }
      expect((await removeSample(guest, variantId)).statusCode).toBe(200);
      await add(guest, variantId, 5);
      expect((await removeSample(guest, variantId)).statusCode).toBe(404);
      expect(shape(await cartOf(guest))).toEqual([['product', 5, 'ok']]);
    });

    it('counts samples alone: a cart full of other fabrics still takes one (TN4 of #425)', async () => {
      const colours = (await fabric({ colours: MAX_CART_SAMPLES + 1 })).variants;
      const [first, ...others] = colours.map((variant) => variant.id);
      const guest = { cart: await newGuest(first ?? '', 10) };
      for (const variantId of others) await add(guest, variantId, 10);

      expect((await addSample(guest, first ?? '')).statusCode).toBe(200);
    });

    it('is refused without a sample price, off sale, unknown, or with less than a cut in stock', async () => {
      const none = firstVariant(await fabric({ samplePrice: null }));
      const piece = firstVariant(await product());
      const offSale = await fabric();
      await admin('PATCH', `/admin/products/${offSale.id}`, { version: 1, status: 'draft' });
      for (const variantId of [none, piece, firstVariant(offSale), crypto.randomUUID()]) {
        const response = await addSample({}, variantId);
        expect(response.statusCode).toBe(404);
        expect(problemCode(response)).toBe('not_found');
      }

      // The minimum cut is 0.5 m: 40 cm cannot be bought, so it has no sample either.
      const remnant = await addSample({}, firstVariant(await fabric({ stock: 4 })));
      expect(remnant.statusCode).toBe(409);
      expect(problemCode(remnant)).toBe('insufficient_stock');
      expect((await addSample({}, firstVariant(await fabric({ stock: 5 })))).statusCode).toBe(200);
    });

    it('allows 10 per cart, not 11, even when two race, and leaves product lines their own limit', async () => {
      const colours = (await fabric({ colours: 12 })).variants.map((variant) => variant.id);
      const customer = { token: await signIn('customer') };
      for (const variantId of colours.slice(0, 9)) {
        expect((await addSample(customer, variantId)).statusCode).toBe(200);
      }

      const last = await Promise.all(
        colours.slice(9, 11).map((variantId) => addSample(customer, variantId)),
      );

      expect(last.map((response) => response.statusCode).sort()).toEqual([200, 400]);
      const over = await addSample(customer, colours[11] ?? '');
      expect(problemCode(over)).toBe('cart_limit');
      expect((await cartOf(customer)).lines).toHaveLength(10);
      // One already there is no eleventh, and a length still fits.
      expect((await addSample(customer, colours[0] ?? '')).statusCode).toBe(200);
      expect((await add(customer, colours[11] ?? '', 5)).statusCode).toBe(200);
    });

    it('is flagged, outside the subtotal, once samples end or the colour runs out', async () => {
      const ended = await fabric();
      const soldOut = firstVariant(await fabric());
      const customer = { token: await signIn('customer') };
      await addSample(customer, firstVariant(ended));
      await addSample(customer, soldOut);

      await admin('PATCH', `/admin/products/${ended.id}`, { version: 1, samplePrice: null });
      await setStock(soldOut, 4);

      const cart = await cartOf(customer);
      expect(shape(cart)).toEqual([
        ['sample', 1, 'unavailable'],
        ['sample', 1, 'insufficient_stock'],
      ]);
      expect(cart.subtotal.amount).toBe(0);
    });

    it('stays one sample when both carts have it on sign-in, and the lengths still add up', async () => {
      const variantId = firstVariant(await fabric());
      const token = await signIn('customer');
      await addSample({ token }, variantId);
      await add({ token }, variantId, 5);
      const guest = await newGuest(variantId, 6);
      await addSample({ cart: guest }, variantId);

      const response = await app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: { authorization: `Bearer ${token}`, 'x-cart-token': guest },
      });

      expect(shape(cartSchema.parse(response.json()))).toEqual([
        ['sample', 1, 'ok'],
        ['product', 11, 'ok'],
      ]);
    });

    it('is out of another caller’s reach', async () => {
      const variantId = firstVariant(await fabric());
      const alice = { token: await signIn('customer') };
      await addSample(alice, variantId);

      for (const other of [{ token: await signIn('customer') }, {}] as Who[]) {
        expect((await cartOf(other)).lines).toEqual([]);
        expect((await removeSample(other, variantId)).statusCode).toBe(404);
      }
      expect((await cartOf(alice)).lines).toHaveLength(1);
    });

    it('is never more than one per line in the database either', async () => {
      const variantId = firstVariant(await fabric());
      const cart = cartSchema.parse((await addSample({}, variantId)).json());
      const [row] = await database.db
        .select({ id: carts.id })
        .from(carts)
        .where(eq(carts.guestTokenHash, hashCartToken(cart.cartToken ?? '')));

      await expect(
        database.db
          .update(cartItems)
          .set({ quantity: 2 })
          .where(eq(cartItems.cartId, row?.id ?? '')),
      ).rejects.toMatchObject({ cause: { constraint: 'cart_items_one_sample' } });
    });
  });

  describe('cleanup job', () => {
    it('deletes expired guest carts with their lines, and nothing else', async () => {
      const variantId = firstVariant(await product());
      const expired = await newGuest(variantId);
      const active = await newGuest(variantId);
      const erin = await signIn('customer');
      await add({ token: erin }, variantId, 1);
      await database.db
        .update(carts)
        .set({ expiresAt: sql`now() - interval '1 minute'` })
        .where(eq(carts.guestTokenHash, hashCartToken(expired)));

      await new CartCleanupJob(database.db).handle();

      const hashes = (await database.db.select({ hash: carts.guestTokenHash }).from(carts)).map(
        (row) => row.hash,
      );
      expect(hashes).not.toContain(hashCartToken(expired));
      expect(hashes).toContain(hashCartToken(active));
      expect((await cartOf({ token: erin })).lines).toHaveLength(1);
      const orphanLines = await database.db.execute(
        sql`SELECT 1 FROM ${cartItems} WHERE ${cartItems.cartId} NOT IN (SELECT ${carts.id} FROM ${carts})`,
      );
      expect(orphanLines.rows).toEqual([]);
    });

    /** Guest carts straight into the table, each with its own token, expiring at `expiresAt`. */
    async function guestCarts(count: number, expiresAt: Date): Promise<string[]> {
      const rows = await database.db
        .insert(carts)
        .values(
          Array.from({ length: count }, () => ({
            guestTokenHash: hashCartToken(randomBytes(32).toString('base64url')),
            expiresAt,
          })),
        )
        .returning({ id: carts.id });
      return rows.map((row) => row.id);
    }

    const remaining = async (ids: readonly string[]) =>
      (
        await database.db
          .select({ id: carts.id })
          .from(carts)
          .where(inArray(carts.id, [...ids]))
      ).length;

    it('deletes more expired carts than one batch holds (#183 TI6)', async () => {
      const ids = await guestCarts(CART_CLEANUP_BATCH + 5, new Date(Date.now() - 60_000));

      await new CartCleanupJob(database.db).handle();

      expect(await remaining(ids)).toBe(0);
    });

    it('counts a cart expiring at that very moment as expired (#183 TI6)', async () => {
      const at = new Date(Date.now() + 60_000);
      const ids = await guestCarts(1, at);
      const job = new CartCleanupJob(database.db);

      expect(await job.deleteExpired(sql`${at.toISOString()}::timestamptz`, 10)).toBe(1);
      expect(await remaining(ids)).toBe(0);
    });

    it('skips a cart another run holds, instead of waiting for it (#183 TI6)', async () => {
      const [held, free] = await guestCarts(2, new Date(Date.now() - 60_000));
      const job = new CartCleanupJob(database.db);

      const deleted = await whileRowsLocked(
        database.db,
        (tx) =>
          tx
            .select()
            .from(carts)
            .where(eq(carts.id, held ?? ''))
            .for('update'),
        () => job.deleteExpired(sql`now()`, 10),
      );

      expect(deleted).toBe(1);
      expect(await remaining([held ?? ''])).toBe(1);
      expect(await remaining([free ?? ''])).toBe(0);
      await job.handle();
    });
  });

  describe('fabric sold by length (ADR 0032)', () => {
    /**
     * An active fabric: `pricePerMetre` kopiykas, minimum and step in 10 cm steps. A minimum off
     * the step is written straight to the table, like one saved before the API refused it
     * (#425 N9).
     */
    async function fabric(
      options: { min?: number; step?: number; pricePerMetre?: number; stock?: number } = {},
    ): Promise<AdminProduct> {
      const minQuantity = options.min ?? 5;
      const quantityStep = options.step ?? 1;
      const old = minQuantity % quantityStep !== 0;
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон') },
        status: 'active',
        variants: [
          {
            measure: 'length',
            sku: unique('FAB'),
            pricePerMetre: { amount: options.pricePerMetre ?? 24_550, currency: 'UAH' },
            ...(!old && { minQuantity, quantityStep }),
          },
        ],
      });
      const created = adminProductSchema.parse(response.json());
      if (old) {
        await database.db
          .update(productVariants)
          .set({ minQuantity, quantityStep })
          .where(eq(productVariants.id, firstVariant(created)));
      }
      await setStock(firstVariant(created), options.stock ?? 2000);
      return created;
    }

    function patch(who: Who, variantId: string, quantity: number) {
      return call(who, 'PATCH', `/store/cart/items/${variantId}`, { quantity });
    }

    it('holds a length in 10 cm steps, priced per 10 cm, with its measure and price per metre', async () => {
      const variantId = firstVariant(await fabric());
      const token = await newGuest(variantId, 13);

      const [line] = (await cartOf({ cart: token })).lines;
      expect(line).toMatchObject({
        quantity: 13,
        measure: 'length',
        minQuantity: 5,
        quantityStep: 1,
        unitPrice: { amount: 2455, currency: 'UAH' },
        pricePerMetre: { amount: 24_550, currency: 'UAH' },
        lineTotal: { amount: 31_915, currency: 'UAH' },
        status: 'ok',
      });
    });

    it('adds a length that fits to one already in the cart, and keeps it on sign-in (#425 N9)', async () => {
      const variantId = firstVariant(await fabric({ min: 6, step: 3 }));
      const token = await newGuest(variantId, 6);
      expect((await add({ cart: token }, variantId, 9)).statusCode).toBe(200);
      expect((await cartOf({ cart: token })).lines[0]).toMatchObject({
        quantity: 15,
        status: 'ok',
      });

      const customer = await signIn('customer');
      await add({ token: customer }, variantId, 6);
      const merged = await app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: { authorization: `Bearer ${customer}`, 'x-cart-token': token },
      });
      expect(cartSchema.parse(merged.json()).lines[0]).toMatchObject({
        quantity: 21,
        status: 'ok',
      });
    });

    it('refuses a length below the minimum or off the step, and over 100 m', async () => {
      const variantId = firstVariant(await fabric({ min: 5, step: 2 }));

      const short = await add({}, variantId, 4);
      expect(short.statusCode).toBe(400);
      expect(problemCode(short)).toBe('invalid_quantity');
      expect(problemCode(await add({}, variantId, 6))).toBe('invalid_quantity');

      const token = await newGuest(variantId, 999);
      const over = await add({ cart: token }, variantId, 2);
      expect(problemCode(over)).toBe('cart_limit');
      expect((await cartOf({ cart: token })).lines.map((line) => line.quantity)).toEqual([999]);
    });

    it('adds to a length only in whole steps, and changes it within the same rules', async () => {
      const variantId = firstVariant(await fabric({ min: 5, step: 2 }));
      const token = await newGuest(variantId, 5);

      // 5 + 5 = 10 is off the step from the minimum (5, 7, 9, …).
      expect(problemCode(await add({ cart: token }, variantId, 5))).toBe('invalid_quantity');
      expect((await patch({ cart: token }, variantId, 9)).statusCode).toBe(200);
      expect(problemCode(await patch({ cart: token }, variantId, 3))).toBe('invalid_quantity');
      expect(problemCode(await patch({ cart: token }, variantId, 10))).toBe('invalid_quantity');
      expect((await cartOf({ cart: token })).lines.map((line) => line.quantity)).toEqual([9]);
    });

    it('flags a line that no longer fits after staff change the minimum, outside the subtotal', async () => {
      const created = await fabric({ min: 5 });
      const variantId = firstVariant(created);
      const token = await newGuest(variantId, 6);
      const edited = await admin('PATCH', `/admin/variants/${variantId}`, {
        version: 1,
        minQuantity: 10,
      });
      expect(edited.statusCode).toBe(200);

      const cart = await cartOf({ cart: token });
      expect(cart.lines[0]?.status).toBe('invalid_quantity');
      expect(cart.subtotal.amount).toBe(0);
      // The customer fixes it by choosing a length that fits.
      expect((await patch({ cart: token }, variantId, 10)).statusCode).toBe(200);
      expect((await cartOf({ cart: token })).lines[0]?.status).toBe('ok');
    });

    it('adds lengths up to 100 m on sign-in, and flags a sum off the step', async () => {
      const long = firstVariant(await fabric());
      const stepped = firstVariant(await fabric({ min: 5, step: 2 }));
      const customer = await signIn('customer');
      await add({ token: customer }, long, 600);
      await add({ token: customer }, stepped, 5);
      const guest = await newGuest(long, 600);
      await add({ cart: guest }, stepped, 5);

      const response = await app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: { authorization: `Bearer ${customer}`, 'x-cart-token': guest },
      });
      expect(response.statusCode).toBe(200);
      const cart = cartSchema.parse(response.json());
      expect(
        Object.fromEntries(
          cart.lines.map((line) => [line.variantId, [line.quantity, line.status]]),
        ),
      ).toEqual({ [long]: [1000, 'ok'], [stepped]: [10, 'invalid_quantity'] });
    });

    it('still brings pieces back to 99 on sign-in', async () => {
      const variantId = firstVariant(await product({ stock: 500 }));
      const customer = await signIn('customer');
      await add({ token: customer }, variantId, 60);
      const guest = await newGuest(variantId, 60);

      const response = await app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: { authorization: `Bearer ${customer}`, 'x-cart-token': guest },
      });
      expect(cartSchema.parse(response.json()).lines.map((line) => line.quantity)).toEqual([99]);
    });
  });
});
