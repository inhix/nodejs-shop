import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminUserListSchema,
  adminUserSchema,
  problemDetailsSchema,
  sessionSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { startHibpMock } from '../support/hibp.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';

interface Account {
  readonly id: string;
  readonly email: string;
  readonly token: string;
}

describe('staff administration of users (real Postgres)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let passwordHash: string;
  let counter = 0;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    hibp = startHibpMock();
    app = await createApp(
      parseConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    passwordHash = await hashPassword(PASSWORD);
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  /** A user with the given role, signed in. Staff accounts never come from sign-up. */
  async function account(role: Role, emailPrefix = 'user'): Promise<Account> {
    counter += 1;
    const email = `${emailPrefix}${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({ email, passwordHash, firstName: 'Test', lastName: 'User', role })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return { id: user.id, email, token: sessionSchema.parse(login.json()).token };
  }

  function bearer(token: string) {
    return { authorization: `Bearer ${token}` };
  }

  async function statusOfMe(token: string): Promise<number> {
    return (await app.inject({ method: 'GET', url: '/me', headers: bearer(token) })).statusCode;
  }

  async function changeRole(token: string, userId: string, role: string, requestId = 'req') {
    return app.inject({
      method: 'PUT',
      url: `/admin/users/${userId}/role`,
      headers: { ...bearer(token), 'x-request-id': requestId },
      payload: { role },
    });
  }

  async function auditFor(entityId: string) {
    return database.db.select().from(auditLog).where(eq(auditLog.entityId, entityId));
  }

  describe('access', () => {
    const routes = [
      ['GET /admin/users', 'GET', () => '/admin/users'],
      ['PUT /admin/users/{id}/role', 'PUT', () => `/admin/users/${randomUUID()}/role`],
      [
        'DELETE /admin/users/{id}/sessions',
        'DELETE',
        () => `/admin/users/${randomUUID()}/sessions`,
      ],
    ] as const;

    it.each(routes)('%s needs a session (401)', async (_name, method, url) => {
      const response = await app.inject({ method, url: url(), payload: { role: 'staff' } });
      expect(response.statusCode).toBe(401);
    });

    it.each(routes)('%s is forbidden to customers and staff (403)', async (_name, method, url) => {
      for (const role of ['customer', 'staff'] as const) {
        const { token } = await account(role);
        const response = await app.inject({
          method,
          url: url(),
          headers: bearer(token),
          payload: { role: 'staff' },
        });
        expect(response.statusCode).toBe(403);
        expect(problemDetailsSchema.parse(response.json()).code).toBe('forbidden');
      }
    });
  });

  describe('GET /admin/users', () => {
    it('lists users newest first, page by page, without gaps or repeats', async () => {
      const admin = await account('admin');
      const created = [];
      for (let index = 0; index < 5; index += 1) created.push(await account('customer', 'page'));

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '' : `&cursor=${cursor}`;
        const response = await app.inject({
          method: 'GET',
          url: `/admin/users?limit=2&email=page${query}`,
          headers: bearer(admin.token),
        });
        expect(response.statusCode).toBe(200);
        const page = adminUserListSchema.parse(response.json());
        expect(page.items.length).toBeLessThanOrEqual(2);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor !== null);

      expect(seen).toEqual(created.map((user) => user.id).toReversed());
    });

    it('matches any part of the email, case-insensitively, with % taken literally', async () => {
      const admin = await account('admin');
      const target = await account('customer', 'needle');
      const search = async (email: string) =>
        adminUserListSchema
          .parse(
            (
              await app.inject({
                method: 'GET',
                url: `/admin/users?email=${encodeURIComponent(email)}`,
                headers: bearer(admin.token),
              })
            ).json(),
          )
          .items.map((item) => item.id);
      expect(await search(target.email.slice(1, 9).toUpperCase())).toEqual([target.id]);
      expect(await search('%')).toEqual([]);
    });

    it('rejects a cursor that was not issued by the API', async () => {
      const admin = await account('admin');
      const response = await app.inject({
        method: 'GET',
        url: '/admin/users?cursor=bm90LWEtY3Vyc29y',
        headers: bearer(admin.token),
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('PUT /admin/users/{id}/role', () => {
    it('changes the role, ends the user’s sessions and records who did it', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      const response = await changeRole(admin.token, customer.id, 'staff', 'req-role-1');
      expect(response.statusCode).toBe(200);
      expect(adminUserSchema.parse(response.json())).toMatchObject({
        id: customer.id,
        role: 'staff',
      });
      expect(await statusOfMe(customer.token)).toBe(401);
      expect(await auditFor(customer.id)).toEqual([
        expect.objectContaining({
          actorId: admin.id,
          action: 'user.role_changed',
          changes: { role: { from: 'customer', to: 'staff' } },
          requestId: 'req-role-1',
        }),
      ]);
    });

    it('applies the new permissions at once', async () => {
      const admin = await account('admin');
      const promoted = await account('customer');
      await changeRole(admin.token, promoted.id, 'admin');
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: promoted.email, password: PASSWORD },
      });
      const token = sessionSchema.parse(login.json()).token;
      const list = await app.inject({ method: 'GET', url: '/admin/users', headers: bearer(token) });
      expect(list.statusCode).toBe(200);
    });

    it('refuses an admin’s own role with 403 own_role', async () => {
      const admin = await account('admin');
      const response = await changeRole(admin.token, admin.id, 'customer');
      expect(response.statusCode).toBe(403);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('own_role');
      expect(await statusOfMe(admin.token)).toBe(200);
    });

    it('answers 404 for an unknown user and 400 for an unknown role', async () => {
      const admin = await account('admin');
      expect((await changeRole(admin.token, randomUUID(), 'staff')).statusCode).toBe(404);
      const customer = await account('customer');
      expect((await changeRole(admin.token, customer.id, 'owner')).statusCode).toBe(400);
    });

    it('changes nothing and records nothing when the role is the same', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      expect((await changeRole(admin.token, customer.id, 'customer')).statusCode).toBe(200);
      expect(await statusOfMe(customer.token)).toBe(200);
      expect(await auditFor(customer.id)).toEqual([]);
    });

    it('lets only one of two admins demoting each other at once succeed', async () => {
      // A race only shows when the two requests interleave, so try several pairs at once.
      const pairs = await Promise.all(
        Array.from({ length: 10 }, async () => [await account('admin'), await account('admin')]),
      );
      const outcomes = await Promise.all(
        pairs.map(async ([first, second]) => {
          if (first === undefined || second === undefined) throw new Error('Pair not created');
          const responses = await Promise.all([
            changeRole(first.token, second.id, 'customer'),
            changeRole(second.token, first.id, 'customer'),
          ]);
          const admins = await database.db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.role, 'admin'), inArray(users.id, [first.id, second.id])));
          return {
            statuses: responses.map((response) => response.statusCode).toSorted(),
            admins: admins.length,
          };
        }),
      );
      for (const { statuses, admins } of outcomes) {
        // The loser is refused inside the transaction (403), or, if it started after the
        // winner committed, its revoked session is rejected (401).
        expect(statuses[0]).toBe(200);
        expect([401, 403]).toContain(statuses[1]);
        expect(admins).toBe(1);
      }
    });
  });

  describe('DELETE /admin/users/{id}/sessions', () => {
    it('signs the user out everywhere and records who did it', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      const response = await app.inject({
        method: 'DELETE',
        url: `/admin/users/${customer.id}/sessions`,
        headers: { ...bearer(admin.token), 'x-request-id': 'req-signout' },
      });
      expect(response.statusCode).toBe(204);
      expect(await statusOfMe(customer.token)).toBe(401);
      expect(await auditFor(customer.id)).toEqual([
        expect.objectContaining({
          actorId: admin.id,
          action: 'user.sessions_revoked',
          requestId: 'req-signout',
        }),
      ]);
    });

    it('answers 404 for an unknown user', async () => {
      const admin = await account('admin');
      const response = await app.inject({
        method: 'DELETE',
        url: `/admin/users/${randomUUID()}/sessions`,
        headers: bearer(admin.token),
      });
      expect(response.statusCode).toBe(404);
    });
  });
});
