import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminUserListSchema,
  adminUserSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { carts } from '../../src/cart/cart.schema.js';
import {
  backInStockRequests,
  categories,
  products,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { AccountContactReader } from '../../src/users/account-contact.reader.js';
import { hashPassword } from '../../src/users/password.js';
import { StaffNamesReader } from '../../src/users/staff-names.reader.js';
import { EmailVerificationService } from '../../src/users/email-verification.service.js';
import { PasswordResetService } from '../../src/users/password-reset.service.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

interface Account {
  readonly id: string;
  readonly email: string;
  readonly token: string;
}

describe('POST /admin/users/{id}/deletion (real Postgres, #597)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let passwordHash: string;
  let admin: Account;

  beforeAll(async () => {
    database = await createTestDatabase();
    hibp = startHibpMock();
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
    passwordHash = await hashPassword(PASSWORD);
    admin = await account('admin');
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  function call(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    token?: string,
    payload?: object,
  ) {
    return app.inject({
      method,
      url,
      ...(token !== undefined && { headers: { authorization: `Bearer ${token}` } }),
      ...(payload !== undefined && { payload }),
    });
  }

  const signIn = (email: string) =>
    call('POST', '/auth/login', undefined, { email, password: PASSWORD });

  async function account(role: Role = 'customer'): Promise<Account> {
    const email = `${role}-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash,
        firstName: 'Олена',
        lastName: 'Коваль',
        paternalName: 'Іванівна',
        phone: '+380501234567',
        role,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    const { token } = sessionSchema.parse((await signIn(email)).json());
    return { id: user.id, email, token: await pastSecondFactor(database.db, token) };
  }

  const remove = (person: Account, email = person.email, by = admin) =>
    call('POST', `/admin/users/${person.id}/deletion`, by.token, { email });

  async function order(userId: string): Promise<string> {
    const [row] = await database.db
      .insert(orders)
      .values({
        userId,
        status: 'confirmed',
        paymentMethod: 'cod',
        customerEmail: 'olena@example.com',
        customerPhone: '+380501234567',
        customerLastName: 'Коваль',
        customerFirstName: 'Олена',
        subtotalAmount: 1_000,
        totalAmount: 1_000,
      })
      .returning({ id: orders.id });
    if (row === undefined) throw new Error('No order inserted');
    return row.id;
  }

  async function soldOutVariant(): Promise<string> {
    const { db } = database;
    const name = { uk: 'Льон' };
    const [category] = await db.insert(categories).values({ slug: 'fabric', name }).returning();
    const [product] = await db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: 'linen', name })
      .returning();
    const [variant] = await db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: 'LEN-1', priceAmount: 9_000 })
      .returning();
    return variant?.id ?? '';
  }

  async function rowOf(id: string) {
    const [row] = await database.db.select().from(users).where(eq(users.id, id));
    return row;
  }

  function codeOf(response: { json: () => unknown }): string | undefined {
    return problemDetailsSchema.parse(response.json()).code;
  }

  it('leaves nothing that names the person, keeps the order, and records who did it', async () => {
    const person = await account();
    const orderId = await order(person.id);
    await database.db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, orderId));
    await database.db.insert(carts).values({ userId: person.id });
    const variantId = await soldOutVariant();
    const others = 'somebody-else@example.com';
    await database.db.insert(backInStockRequests).values([
      { variantId, email: person.email, locale: 'uk' },
      { variantId, email: others, locale: 'uk' },
    ]);

    expect((await remove(person)).statusCode).toBe(204);

    const row = await rowOf(person.id);
    expect(row).toMatchObject({
      email: `${person.id}@deleted.invalid`,
      firstName: 'покупець',
      lastName: 'Видалений',
      paternalName: null,
      phone: null,
      emailVerifiedAt: null,
    });
    expect(row?.deletedAt).toBeInstanceOf(Date);
    expect(row?.passwordHash).not.toBe(passwordHash);
    const { db } = database;
    expect(await db.select().from(sessions).where(eq(sessions.userId, person.id))).toEqual([]);
    expect(await db.select().from(carts).where(eq(carts.userId, person.id))).toEqual([]);
    expect(await db.select().from(backInStockRequests)).toMatchObject([{ email: others }]);
    const [kept] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(kept).toMatchObject({ userId: person.id, customerLastName: 'Коваль' });
    const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, person.id));
    expect(audit).toMatchObject([{ action: 'user.deleted', actorId: admin.id }]);
    expect(JSON.stringify(audit)).not.toContain(person.email);
  });

  it('ends the account, and its email can register again', async () => {
    const person = await account();
    expect((await remove(person)).statusCode).toBe(204);
    expect((await call('GET', '/me', person.token)).statusCode).toBe(401);
    expect((await signIn(person.email)).statusCode).toBe(401);
    const again = await call('POST', '/auth/register', undefined, {
      email: person.email,
      password: PASSWORD,
      firstName: 'Олена',
      lastName: 'Коваль',
    });
    expect(again.statusCode).toBe(201);
    expect(sessionSchema.parse(again.json()).user.id).not.toBe(person.id);
  });

  it('shows it as deleted on its page only, and nothing more can be done to it', async () => {
    const person = await account();
    await remove(person);
    const page = adminUserSchema.parse(
      (await call('GET', `/admin/users/${person.id}`, admin.token)).json(),
    );
    expect(page.deletedAt).not.toBeNull();
    const list = await call('GET', '/admin/users?limit=100', admin.token);
    expect(adminUserListSchema.parse(list.json()).items.map(({ id }) => id)).not.toContain(
      person.id,
    );
    expect((await remove(person)).statusCode).toBe(404);
    const role = await call('PUT', `/admin/users/${person.id}/role`, admin.token, {
      role: 'customer',
    });
    expect(role.statusCode).toBe(404);
  });

  it('is refused while an order has not ended, and changes nothing', async () => {
    const person = await account();
    await order(person.id);
    await database.db.insert(carts).values({ userId: person.id });
    const refused = await remove(person);
    expect([refused.statusCode, codeOf(refused)]).toEqual([409, 'orders_in_progress']);
    expect(await rowOf(person.id)).toMatchObject({ email: person.email, deletedAt: null });
    expect(await database.db.select().from(carts).where(eq(carts.userId, person.id))).toHaveLength(
      1,
    );
  });

  it('counts guest orders with the confirmed email, but not with an unconfirmed one (#613)', async () => {
    const guestOrderOf = async (person: Account) => {
      const orderId = await order(person.id);
      await database.db
        .update(orders)
        .set({ userId: null, accessTokenHash: randomUUID(), customerEmail: person.email })
        .where(eq(orders.id, orderId));
    };
    const confirmed = await account();
    await guestOrderOf(confirmed);
    expect(codeOf(await remove(confirmed))).toBe('orders_in_progress');

    // Anyone can sign up with somebody else's address: that person's orders are not theirs.
    const unconfirmed = await account();
    await guestOrderOf(unconfirmed);
    await database.db
      .update(users)
      .set({ emailVerifiedAt: null })
      .where(eq(users.id, unconfirmed.id));
    expect((await remove(unconfirmed)).statusCode).toBe(204);
  });

  it('ends a password reset link sent before', async () => {
    const person = await account();
    const issued = await app.get(PasswordResetService, { strict: false }).issueToken(person.id);
    expect((await remove(person)).statusCode).toBe(204);
    const used = await call('POST', '/auth/password-reset/confirm', undefined, {
      token: issued?.token,
      newPassword: 'another horse battery staple',
    });
    expect([used.statusCode, codeOf(used)]).toEqual([400, 'invalid_password_reset_token']);
  });

  it('is refused until money paid twice is given back, a refused refund included', async () => {
    const person = await account();
    const orderId = await order(person.id);
    const { db } = database;
    await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, orderId));
    const [paid] = await db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: randomUUID(),
        idempotencyKey: randomUUID(),
        expiresAt: new Date(),
        status: 'succeeded',
        settledAt: new Date(),
        amount: 1_000,
        excessReason: 'order_not_payable',
      })
      .returning({ id: payments.id });
    const refund = {
      paymentId: paid?.id ?? '',
      orderId,
      reason: 'excess',
      method: 'provider',
      amount: 1_000,
    } as const;
    expect(codeOf(await remove(person))).toBe('orders_in_progress');
    await db.insert(refunds).values({ ...refund, status: 'failed' });
    expect(codeOf(await remove(person))).toBe('orders_in_progress');
    await db.insert(refunds).values({ ...refund, status: 'succeeded' });
    expect((await remove(person)).statusCode).toBe(204);
  });

  it('waits for an order being placed at that moment, and is then refused', async () => {
    const person = await account();
    const checkout = await database.pool.connect();
    try {
      await checkout.query('BEGIN');
      // What inserting an order does to its customer's row.
      await checkout.query('SELECT id FROM users WHERE id = $1 FOR KEY SHARE', [person.id]);
      const removing = Promise.resolve(remove(person));
      await waitForLockWait(database.pool);
      await checkout.query(
        `INSERT INTO orders (user_id, status, payment_method, customer_email, customer_phone,
           customer_last_name, customer_first_name, subtotal_amount, total_amount)
         VALUES ($1, 'confirmed', 'cod', 'olena@example.com', '+380501234567', 'Коваль', 'Олена', 1000, 1000)`,
        [person.id],
      );
      await checkout.query('COMMIT');
      expect(codeOf(await removing)).toBe('orders_in_progress');
    } finally {
      checkout.release();
    }
  });

  it('is refused for another email, for staff, and to everyone but administrators', async () => {
    const person = await account();
    const mistyped = await remove(person, 'someone-else@example.com');
    expect(mistyped.statusCode).toBe(400);
    expect(validationProblemSchema.parse(mistyped.json()).errors).toMatchObject([
      { pointer: '/email', code: 'email_mismatch' },
    ]);

    const colleague = await account('staff');
    expect(codeOf(await remove(colleague))).toBe('not_a_customer');
    expect(codeOf(await remove(admin))).toBe('not_a_customer');

    expect((await remove(person, person.email, colleague)).statusCode).toBe(403);
    expect((await remove(person, person.email, person)).statusCode).toBe(403);
    const signedOut = await call('POST', `/admin/users/${person.id}/deletion`, undefined, {
      email: person.email,
    });
    expect(signedOut.statusCode).toBe(401);
    expect(await rowOf(person.id)).toMatchObject({ email: person.email, deletedAt: null });
  });

  it('writes nothing back from a profile change under way', async () => {
    const person = await account();
    const deleting = await database.pool.connect();
    try {
      await deleting.query('BEGIN');
      await deleting.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [person.id]);
      const saving = Promise.resolve(call('PATCH', '/me', person.token, { firstName: 'Ольга' }));
      await waitForLockWait(database.pool);
      await deleting.query('UPDATE users SET deleted_at = now() WHERE id = $1', [person.id]);
      await deleting.query('COMMIT');
      expect((await saving).statusCode).toBe(401);
      expect(await rowOf(person.id)).toMatchObject({ firstName: 'Олена' });
    } finally {
      deleting.release();
    }
  });

  it('sends no waiting email to it, and names a former colleague without a name', async () => {
    const person = await account('staff');
    const asCustomer = await call('PUT', `/admin/users/${person.id}/role`, admin.token, {
      role: 'customer',
    });
    expect(asCustomer.statusCode).toBe(200);
    expect((await remove(person)).statusCode).toBe(204);

    expect(await new AccountContactReader(database.db).contactOf(person.id)).toBeUndefined();
    const reset = app.get(PasswordResetService, { strict: false });
    expect(await reset.recipient(person.id)).toBeUndefined();
    expect(await reset.issueToken(person.id)).toBeUndefined();
    const verification = app.get(EmailVerificationService, { strict: false });
    expect(await verification.pendingVerification(person.id)).toBeUndefined();
    expect(await verification.issueToken(person.id)).toBeUndefined();
    expect(await new StaffNamesReader(database.db).namesOf([person.id])).toEqual(
      new Map([[person.id, 'Видалений працівник']]),
    );
  });
});
