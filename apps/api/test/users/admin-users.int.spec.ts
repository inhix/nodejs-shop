import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { secondFactors, sessions, users } from '../../src/users/users.schema.js';
import { startHibpMock } from '../support/hibp.js';
import { failInsertsInto, createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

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
  /** A second API instance on the same database, as on ECS: in-process queues don't span it. */
  let otherInstance: NestFastifyApplication;
  let passwordHash: string;
  let counter = 0;

  async function startApp(): Promise<NestFastifyApplication> {
    const instance = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        // Requests come from a trusted proxy (inject's 127.0.0.1), as behind Next.js and the
        // load balancer, so the request IDs these tests send are used (#100).
        TRUST_PROXY: '127.0.0.1',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await instance.init();
    await instance.getHttpAdapter().getInstance().ready();
    return instance;
  }

  beforeAll(async () => {
    database = await createTestDatabase();
    hibp = startHibpMock();
    [app, otherInstance] = await Promise.all([startApp(), startApp()]);
    passwordHash = await hashPassword(PASSWORD);
  });

  afterAll(async () => {
    await Promise.all([app.close(), otherInstance.close()]);
    hibp.close();
    await database.stop();
  });

  /** A user with the given role, signed in. Staff accounts never come from sign-up. */
  /** A signed-in account; verified unless told otherwise (staff roles need it, #267). */
  async function account(
    role: Role,
    emailPrefix = 'user',
    options: { verified?: boolean } = {},
  ): Promise<Account> {
    counter += 1;
    const email = `${emailPrefix}${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash,
        firstName: 'Test',
        lastName: 'User',
        role,
        emailVerifiedAt: options.verified === false ? null : new Date(),
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return {
      id: user.id,
      email,
      token: await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token),
    };
  }

  function bearer(token: string) {
    return { authorization: `Bearer ${token}` };
  }

  async function statusOfMe(token: string): Promise<number> {
    return (await app.inject({ method: 'GET', url: '/me', headers: bearer(token) })).statusCode;
  }

  async function changeRole(
    token: string,
    userId: string,
    role: string,
    requestId = 'req',
    target = app,
  ) {
    return target.inject({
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
      ['GET /admin/users/{id}', 'GET', () => `/admin/users/${randomUUID()}`],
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
          url: `/admin/users?limit=2&q=page${query}`,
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
                url: `/admin/users?q=${encodeURIComponent(email)}`,
                headers: bearer(admin.token),
              })
            ).json(),
          )
          .items.map((item) => item.id);
      expect(await search(target.email.slice(1, 9).toUpperCase())).toEqual([target.id]);
      expect(await search('%')).toEqual([]);
    });

    it('finds a name by its words in any order, among the roles asked for (#481)', async () => {
      const admin = await account('admin');
      const olena = await account('staff', 'olena');
      const other = await account('customer', 'other');
      const named = { firstName: 'Олена', lastName: 'Коваль-Тестова' };
      await database.db
        .update(users)
        .set(named)
        .where(inArray(users.id, [olena.id, other.id]));
      const list = async (query: Record<string, string>) => {
        const response = await app.inject({
          method: 'GET',
          url: `/admin/users?${new URLSearchParams(query).toString()}`,
          headers: bearer(admin.token),
        });
        expect(response.statusCode).toBe(200);
        return adminUserListSchema.parse(response.json()).items.map((item) => item.id);
      };
      expect(await list({ q: 'коваль олен' })).toEqual([other.id, olena.id]);
      expect(await list({ q: 'Коваль other' })).toEqual([other.id]);
      expect(await list({ q: 'Коваль Ірина' })).toEqual([]);
      expect(await list({ q: 'Коваль', role: 'staff,admin' })).toEqual([olena.id]);
      expect(await list({ q: 'Коваль', role: 'customer' })).toEqual([other.id]);
      const staff = await list({ role: 'staff,admin', limit: '100' });
      expect(staff).toEqual(expect.arrayContaining([admin.id, olena.id]));
      expect(staff).not.toContain(other.id);
    });

    it('refuses a role that does not exist', async () => {
      const admin = await account('admin');
      for (const role of ['owner', 'staff,', '']) {
        const response = await app.inject({
          method: 'GET',
          url: `/admin/users?role=${role}`,
          headers: bearer(admin.token),
        });
        expect(response.statusCode).toBe(400);
      }
    });

    it('says who has the second factor on, not only started (#481)', async () => {
      const admin = await account('admin', 'factor');
      const on = await account('staff', 'factor');
      const started = await account('staff', 'factor');
      // `account` gives staff a second factor; this one has not confirmed theirs yet.
      await database.db.delete(secondFactors).where(eq(secondFactors.userId, started.id));
      await database.db
        .insert(secondFactors)
        .values({ userId: started.id, pendingSecretSealed: 'sealed' });
      const response = await app.inject({
        method: 'GET',
        url: '/admin/users?q=factor',
        headers: bearer(admin.token),
      });
      const { items } = adminUserListSchema.parse(response.json());
      expect(items.map(({ id, secondFactor }) => [id, secondFactor])).toEqual([
        [started.id, false],
        [on.id, true],
        [admin.id, true],
      ]);

      const demoted = await changeRole(admin.token, on.id, 'customer');
      expect(adminUserSchema.parse(demoted.json()).secondFactor).toBe(false);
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

  describe('GET /admin/users/{id}', () => {
    it('answers one user, and 404 for nobody (#482)', async () => {
      const admin = await account('admin');
      const target = await account('customer');
      const get = (id: string) =>
        app.inject({ method: 'GET', url: `/admin/users/${id}`, headers: bearer(admin.token) });

      const found = await get(target.id);
      expect(found.statusCode).toBe(200);
      expect(adminUserSchema.parse(found.json())).toMatchObject({
        id: target.id,
        email: target.email,
        role: 'customer',
        secondFactor: false,
      });

      const missing = await get(randomUUID());
      expect(missing.statusCode).toBe(404);
      expect(problemDetailsSchema.parse(missing.json()).code).toBe('not_found');
    });
  });

  describe('PUT /admin/users/{id}/role', () => {
    it('refuses a staff role for an unverified email with 409, and still lets a role go down (#267)', async () => {
      const admin = await account('admin');
      const unverified = await account('customer', 'user', { verified: false });

      const promote = await app.inject({
        method: 'PUT',
        url: `/admin/users/${unverified.id}/role`,
        headers: bearer(admin.token),
        payload: { role: 'staff' },
      });

      expect(promote.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(promote.json()).code).toBe('email_not_verified');
      const [row] = await database.db.select().from(users).where(eq(users.id, unverified.id));
      expect(row?.role).toBe('customer');

      const unverifiedStaff = await account('staff', 'user', { verified: false });
      const demote = await app.inject({
        method: 'PUT',
        url: `/admin/users/${unverifiedStaff.id}/role`,
        headers: bearer(admin.token),
        payload: { role: 'customer' },
      });
      expect(demote.statusCode).toBe(200);
      expect(adminUserSchema.parse(demote.json())).toMatchObject({
        role: 'customer',
        emailVerified: false,
      });
    });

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
      const token = await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
      const list = await app.inject({ method: 'GET', url: '/admin/users', headers: bearer(token) });
      expect(list.statusCode).toBe(200);
    });

    it('logs who was refused and why, never an email (#145)', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn');
      try {
        const staff = await account('staff');
        const admin = await account('admin');
        expect((await changeRole(staff.token, admin.id, 'customer')).statusCode).toBe(403);
        expect((await changeRole(admin.token, admin.id, 'customer')).statusCode).toBe(403);

        const calls = warn.mock.calls as unknown as [unknown, unknown][];
        expect(calls).toContainEqual([
          {
            userId: staff.id,
            ip: '127.0.0.1',
            role: 'staff',
            permission: 'users:manage',
            method: 'PUT',
            route: '/admin/users/:id/role',
          },
          'Permission denied',
        ]);
        expect(calls).toContainEqual([
          { actorId: admin.id, targetId: admin.id, action: 'change_role', reason: 'own_role' },
          'Admin action refused',
        ]);
        expect(JSON.stringify(calls)).not.toContain('@example.com');
      } finally {
        warn.mockRestore();
      }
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
        pairs.map(async ([first, second], index) => {
          if (first === undefined || second === undefined) throw new Error('Pair not created');
          // Half the pairs race inside one instance (the in-process queue), half across two
          // instances (only the row locks serialize those). No answer may be a 500 (#74).
          const responses = await Promise.all([
            changeRole(first.token, second.id, 'customer'),
            changeRole(
              second.token,
              first.id,
              'customer',
              'req',
              index % 2 === 0 ? app : otherInstance,
            ),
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

    it('keeps the pool free for other requests while role changes wait (#74)', async () => {
      const admin = await account('admin');
      const bystander = await account('customer');
      const targets = await Promise.all(Array.from({ length: 12 }, () => account('customer')));
      const other = await database.pool.connect();
      try {
        // Every role change below waits for this lock on the acting admin's row. More of them
        // than the API's 10 pool connections: queued in-process, they hold none while waiting.
        await other.query('BEGIN');
        await other.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [admin.id]);
        const changes = targets.map((target) => changeRole(admin.token, target.id, 'staff'));
        await new Promise((resolve) => setTimeout(resolve, 200));

        const started = Date.now();
        const me = await app.inject({
          method: 'GET',
          url: '/me',
          headers: bearer(bystander.token),
        });
        expect(me.statusCode).toBe(200);
        expect(Date.now() - started).toBeLessThan(2_000);

        await other.query('COMMIT');
        const statuses = (await Promise.all(changes)).map((response) => response.statusCode);
        expect(statuses).toEqual(targets.map(() => 200));
      } finally {
        other.release();
      }
    });

    it('waits while another instance holds an admin row lock, then proceeds', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      // Stands in for another instance in the middle of a role change. FOR NO KEY UPDATE
      // conflicts with the service's FOR UPDATE but not with the KEY SHARE lock that the
      // audit row's foreign key takes, so only the service's own row lock can make it wait.
      const other = await database.pool.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [admin.id]);
        let settled = false;
        const change = changeRole(admin.token, customer.id, 'staff').finally(() => {
          settled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false);
        await other.query('COMMIT');
        expect((await change).statusCode).toBe(200);
      } finally {
        other.release();
      }
    });
  });

  describe('one transaction', () => {
    it('keeps the role and the sessions when the audit entry of a role change fails', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      const undo = await failInsertsInto(database.pool, 'audit_log', 'entity_id', customer.id);
      try {
        expect((await changeRole(admin.token, customer.id, 'staff')).statusCode).toBe(500);
      } finally {
        await undo();
      }
      const [row] = await database.db
        .select({ role: users.role })
        .from(users)
        .where(eq(users.id, customer.id));
      expect(row?.role).toBe('customer');
      expect(await statusOfMe(customer.token)).toBe(200);
    });

    it('signs nobody out when the audit entry of a sign-out fails', async () => {
      const admin = await account('admin');
      const customer = await account('customer');
      const undo = await failInsertsInto(database.pool, 'audit_log', 'entity_id', customer.id);
      try {
        const response = await app.inject({
          method: 'DELETE',
          url: `/admin/users/${customer.id}/sessions`,
          headers: bearer(admin.token),
        });
        expect(response.statusCode).toBe(500);
      } finally {
        await undo();
      }
      expect(await statusOfMe(customer.token)).toBe(200);
    });
  });

  describe('DELETE /admin/users/{id}/sessions', () => {
    it('refuses an admin demoted after the request was authorized (#95)', async () => {
      const admin = await account('admin');
      await account('admin'); // another admin, so demoting this one is allowed
      const customer = await account('customer');
      // Another instance holds the acting admin's row, in the middle of demoting them.
      const other = await database.pool.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [admin.id]);
        const signOut = app.inject({
          method: 'DELETE',
          url: `/admin/users/${customer.id}/sessions`,
          headers: bearer(admin.token),
        });
        await waitForLockWait(database.pool);
        await other.query(`UPDATE users SET role = 'staff' WHERE id = $1`, [admin.id]);
        await other.query('COMMIT');
        const response = await signOut;
        expect(response.statusCode).toBe(403);
        expect(problemDetailsSchema.parse(response.json()).code).toBe('forbidden');
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
      expect(await statusOfMe(customer.token)).toBe(200);
    });

    it('also ends a session that a sign-in is creating right now (#477 V6)', async () => {
      const [admin, customer] = [await account('admin'), await account('customer')];
      const other = await database.pool.connect();
      try {
        await other.query('BEGIN');
        // As a sign-in does: the person's row, then the new session.
        await other.query('SELECT id FROM users WHERE id = $1 FOR SHARE', [customer.id]);
        const signOut = Promise.resolve(
          app.inject({
            method: 'DELETE',
            url: `/admin/users/${customer.id}/sessions`,
            headers: bearer(admin.token),
          }),
        );
        await waitForLockWait(database.pool);
        await other.query(
          `INSERT INTO sessions (id, token_hash, user_id, expires_at)
           VALUES (gen_random_uuid(), 'made-during-sign-out', $1, now() + interval '1 day')`,
          [customer.id],
        );
        await other.query('COMMIT');
        expect((await signOut).statusCode).toBe(204);
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
      const left = await database.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, customer.id));
      expect(left).toEqual([]);
    });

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
