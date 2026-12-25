import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminDiscountCodeListSchema,
  adminDiscountCodeSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { AdminDiscountCode, Role } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { discountCodes } from '../../src/checkout/checkout.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';

describe('staff discount codes (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: { id: string; session: string };
  let customer: { id: string; session: string };

  beforeAll(async () => {
    database = await startMigratedDatabase();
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
        lastName: 'User',
        role,
        emailVerifiedAt: new Date(),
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

  function as(
    who: { session: string } | undefined,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

  let counter = 0;
  /** A fresh code text, unique in this run. */
  const text = (prefix = 'WINTER') => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };

  async function created(body: object = {}): Promise<AdminDiscountCode> {
    const response = await as(staff, 'POST', '/admin/discount-codes', {
      code: text(),
      value: { kind: 'percent', percent: 10 },
      ...body,
    });
    expect(response.statusCode).toBe(201);
    return adminDiscountCodeSchema.parse(response.json());
  }

  async function auditsFor(id: string, action: string) {
    return database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, id), eq(auditLog.action, action)));
  }

  describe('access', () => {
    it.each([
      ['GET', '/admin/discount-codes'],
      ['GET', `/admin/discount-codes/${randomUUID()}`],
      ['POST', '/admin/discount-codes'],
      ['PATCH', `/admin/discount-codes/${randomUUID()}`],
      ['DELETE', `/admin/discount-codes/${randomUUID()}?version=1`],
    ] as const)('%s %s: 401 without a session, 403 for a customer', async (method, url) => {
      const payload = method === 'POST' || method === 'PATCH' ? { version: 1 } : undefined;
      expect((await as(undefined, method, url, payload)).statusCode).toBe(401);
      const forbidden = await as(customer, method, url, payload);
      expect(forbidden.statusCode).toBe(403);
      expect(code(forbidden)).toBe('forbidden');
    });
  });

  describe('POST /admin/discount-codes', () => {
    it('creates a code in upper case with its rules, and audits it', async () => {
      const response = await as(staff, 'POST', '/admin/discount-codes', {
        code: ' new-year-2027 ',
        value: { kind: 'fixed', amount: 20_000 },
        minOrderAmount: 100_000,
        startsAt: '2026-12-20T00:00:00+02:00',
        endsAt: '2027-01-10T00:00:00+02:00',
        maxRedemptions: 500,
        note: 'Instagram, грудень',
      });

      expect(response.statusCode).toBe(201);
      const body = adminDiscountCodeSchema.parse(response.json());
      expect(body).toMatchObject({
        code: 'NEW-YEAR-2027',
        value: { kind: 'fixed', amount: 20_000 },
        minOrder: { amount: 100_000, currency: 'UAH' },
        startsAt: '2026-12-19T22:00:00.000Z',
        endsAt: '2027-01-09T22:00:00.000Z',
        maxRedemptions: 500,
        redemptionCount: 0,
        active: true,
        note: 'Instagram, грудень',
        version: 1,
      });
      const [audit, ...others] = await auditsFor(body.id, 'discount_code.created');
      expect(others).toEqual([]);
      expect(audit?.actorId).toBe(staff.id);
      // Every rule staff chose (#423 M17): with these missing, nobody could tell later what it was.
      expect(audit?.changes).toEqual({
        code: { from: null, to: 'NEW-YEAR-2027' },
        value: { from: null, to: { kind: 'fixed', amount: 20_000 } },
        minOrderAmount: { from: null, to: 100_000 },
        startsAt: { from: null, to: '2026-12-19T22:00:00.000Z' },
        endsAt: { from: null, to: '2027-01-09T22:00:00.000Z' },
        maxRedemptions: { from: null, to: 500 },
        active: { from: null, to: true },
        note: { from: null, to: 'Instagram, грудень' },
      });
    });

    it('takes defaults: any order, no window, no limit, active', async () => {
      const body = await created();
      expect(body).toMatchObject({
        minOrder: { amount: 0, currency: 'UAH' },
        startsAt: null,
        endsAt: null,
        maxRedemptions: null,
        active: true,
        note: null,
      });
      const [audit] = await auditsFor(body.id, 'discount_code.created');
      expect(Object.keys(audit?.changes ?? {}).sort()).toEqual([
        'active',
        'code',
        'minOrderAmount',
        'value',
      ]);
    });

    it('refuses a code that exists in any case with 409 discount_code_taken', async () => {
      const first = await created();
      const again = await as(staff, 'POST', '/admin/discount-codes', {
        code: first.code.toLowerCase(),
        value: { kind: 'percent', percent: 5 },
      });
      expect(again.statusCode).toBe(409);
      expect(code(again)).toBe('discount_code_taken');
    });

    it.each([
      ['a code with a space', { code: 'NEW YEAR' }],
      ['a code too short', { code: 'ABC' }],
      ['a code too long', { code: 'A'.repeat(33) }],
      ['a percent over 100', { value: { kind: 'percent', percent: 101 } }],
      ['a fixed amount of 0', { value: { kind: 'fixed', amount: 0 } }],
      ['a percent with an amount', { value: { kind: 'percent', amount: 100 } }],
      [
        'an end before the start',
        { startsAt: '2027-01-02T00:00:00Z', endsAt: '2027-01-01T00:00:00Z' },
      ],
      ['a limit of 0', { maxRedemptions: 0 }],
    ])('refuses %s with 400', async (_case, body) => {
      const response = await as(staff, 'POST', '/admin/discount-codes', {
        code: text(),
        value: { kind: 'percent', percent: 10 },
        ...body,
      });
      expect(response.statusCode).toBe(400);
      validationProblemSchema.parse(response.json());
    });
  });

  describe('GET /admin/discount-codes', () => {
    it('lists newest first, finds by part of the code in any case, filters by active', async () => {
      const prefix = `FIND${String(Date.now()).slice(-6)}`;
      const older = await created({ code: `${prefix}-A` });
      const newer = await created({ code: `${prefix}-B`, active: false });

      const found = adminDiscountCodeListSchema.parse(
        (await as(staff, 'GET', `/admin/discount-codes?q=${prefix.toLowerCase()}`)).json(),
      );
      expect(found.items.map((item) => item.id)).toEqual([newer.id, older.id]);

      const inactive = adminDiscountCodeListSchema.parse(
        (await as(staff, 'GET', `/admin/discount-codes?q=${prefix}&active=false`)).json(),
      );
      expect(inactive.items.map((item) => item.id)).toEqual([newer.id]);
    });

    it('pages with a cursor', async () => {
      const prefix = `PAGE${String(Date.now()).slice(-6)}`;
      await created({ code: `${prefix}-A` });
      await created({ code: `${prefix}-B` });
      await created({ code: `${prefix}-C` });

      const first = adminDiscountCodeListSchema.parse(
        (await as(staff, 'GET', `/admin/discount-codes?q=${prefix}&limit=2`)).json(),
      );
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = adminDiscountCodeListSchema.parse(
        (
          await as(
            staff,
            'GET',
            `/admin/discount-codes?q=${prefix}&limit=2&cursor=${first.nextCursor ?? ''}`,
          )
        ).json(),
      );
      expect(second.items.map((item) => item.code)).toEqual([`${prefix}-A`]);
      expect(second.nextCursor).toBeNull();
    });

    it('answers 404 for no such code', async () => {
      const response = await as(staff, 'GET', `/admin/discount-codes/${randomUUID()}`);
      expect(response.statusCode).toBe(404);
    });
  });

  describe('PATCH /admin/discount-codes/{id}', () => {
    it('changes the rules, bumps the version, audits only what changed', async () => {
      const original = await created();

      const response = await as(staff, 'PATCH', `/admin/discount-codes/${original.id}`, {
        version: 1,
        value: { kind: 'fixed', amount: 5_000 },
        maxRedemptions: 10,
        active: false,
        note: original.note,
      });

      expect(response.statusCode).toBe(200);
      expect(adminDiscountCodeSchema.parse(response.json())).toMatchObject({
        code: original.code,
        value: { kind: 'fixed', amount: 5_000 },
        maxRedemptions: 10,
        active: false,
        version: 2,
      });
      const [audit] = await auditsFor(original.id, 'discount_code.updated');
      expect(Object.keys(audit?.changes ?? {}).sort()).toEqual([
        'active',
        'maxRedemptions',
        'value',
      ]);
    });

    it('refuses an edit based on an old version with 409 stale_version', async () => {
      const original = await created();
      await as(staff, 'PATCH', `/admin/discount-codes/${original.id}`, {
        version: 1,
        active: false,
      });

      const stale = await as(staff, 'PATCH', `/admin/discount-codes/${original.id}`, {
        version: 1,
        active: true,
      });

      expect(stale.statusCode).toBe(409);
      expect(code(stale)).toBe('stale_version');
    });

    it('locks the value of a used code, and still lets it be retired', async () => {
      const used = await created();
      await database.db
        .update(discountCodes)
        .set({ redemptionCount: 3 })
        .where(eq(discountCodes.id, used.id));

      const revalue = await as(staff, 'PATCH', `/admin/discount-codes/${used.id}`, {
        version: 1,
        value: { kind: 'percent', percent: 50 },
      });
      expect(revalue.statusCode).toBe(409);
      expect(code(revalue)).toBe('discount_code_used');

      const retire = await as(staff, 'PATCH', `/admin/discount-codes/${used.id}`, {
        version: 1,
        active: false,
        endsAt: '2027-02-01T00:00:00Z',
      });
      expect(retire.statusCode).toBe(200);
      expect(adminDiscountCodeSchema.parse(retire.json())).toMatchObject({
        active: false,
        redemptionCount: 3,
      });
    });

    it('refuses moving one side of the window past the other with 409', async () => {
      const original = await created({
        startsAt: '2027-01-01T00:00:00Z',
        endsAt: '2027-02-01T00:00:00Z',
      });

      const response = await as(staff, 'PATCH', `/admin/discount-codes/${original.id}`, {
        version: 1,
        endsAt: '2026-12-01T00:00:00Z',
      });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('invalid_discount_window');
    });

    it('changes nothing, not even the version, when nothing changes', async () => {
      const original = await created();
      const response = await as(staff, 'PATCH', `/admin/discount-codes/${original.id}`, {
        version: 1,
        active: true,
      });
      expect(adminDiscountCodeSchema.parse(response.json()).version).toBe(1);
      expect(await auditsFor(original.id, 'discount_code.updated')).toEqual([]);
    });
  });

  describe('DELETE /admin/discount-codes/{id}', () => {
    it('deletes an unused code and audits it', async () => {
      const unused = await created();

      const response = await as(staff, 'DELETE', `/admin/discount-codes/${unused.id}?version=1`);

      expect(response.statusCode).toBe(204);
      expect(
        await database.db.select().from(discountCodes).where(eq(discountCodes.id, unused.id)),
      ).toEqual([]);
      expect(await auditsFor(unused.id, 'discount_code.deleted')).toHaveLength(1);
    });

    it('refuses a used code with 409 discount_code_used, and an old version with stale_version', async () => {
      const used = await created();
      await database.db
        .update(discountCodes)
        .set({ redemptionCount: 1 })
        .where(eq(discountCodes.id, used.id));
      const refused = await as(staff, 'DELETE', `/admin/discount-codes/${used.id}?version=1`);
      expect(refused.statusCode).toBe(409);
      expect(code(refused)).toBe('discount_code_used');

      const other = await created();
      await as(staff, 'PATCH', `/admin/discount-codes/${other.id}`, { version: 1, active: false });
      const stale = await as(staff, 'DELETE', `/admin/discount-codes/${other.id}?version=1`);
      expect(stale.statusCode).toBe(409);
      expect(code(stale)).toBe('stale_version');
    });
  });
});
