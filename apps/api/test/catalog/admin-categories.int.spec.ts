import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategoryListSchema,
  adminCategorySchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { AdminCategory, Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { CATEGORY_TREE_LOCK } from '../../src/catalog/admin-categories.service.js';
import { categories, products } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

describe('admin categories (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  /** A second API instance on the same database, as on ECS: in-process queues don't span it. */
  let otherInstance: NestFastifyApplication;
  let staffToken: string;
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
    [app, otherInstance] = await Promise.all([startApp(), startApp()]);
    staffToken = await tokenFor('staff');
  });

  afterAll(async () => {
    await Promise.all([app.close(), otherInstance.close()]);
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  async function tokenFor(role: Role): Promise<string> {
    const email = `${unique('cat')}@example.com`;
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

  function bearer(token = staffToken) {
    return { authorization: `Bearer ${token}`, 'x-request-id': 'req-cat' };
  }

  async function create(body: Record<string, unknown>, token = staffToken) {
    return app.inject({
      method: 'POST',
      url: '/admin/categories',
      headers: bearer(token),
      payload: body,
    });
  }

  async function created(body: Record<string, unknown> = {}): Promise<AdminCategory> {
    const response = await create({ name: { uk: unique('Категорія') }, ...body });
    expect(response.statusCode).toBe(201);
    return adminCategorySchema.parse(response.json());
  }

  async function patch(id: string, body: Record<string, unknown>, target = app) {
    return target.inject({
      method: 'PATCH',
      url: `/admin/categories/${id}`,
      headers: bearer(),
      payload: body,
    });
  }

  async function remove(id: string, version: number | string) {
    return app.inject({
      method: 'DELETE',
      url: `/admin/categories/${id}?version=${String(version)}`,
      headers: bearer(),
    });
  }

  function code(response: { json: () => unknown }): string {
    return problemDetailsSchema.parse(response.json()).code;
  }

  async function auditFor(id: string) {
    return database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
  }

  describe('access', () => {
    it('needs a session, and is forbidden to customers', async () => {
      expect((await app.inject({ method: 'GET', url: '/admin/categories' })).statusCode).toBe(401);
      const customer = await tokenFor('customer');
      const list = await app.inject({
        method: 'GET',
        url: '/admin/categories',
        headers: bearer(customer),
      });
      expect(list.statusCode).toBe(403);
      expect((await create({ name: { uk: 'Ні' } }, customer)).statusCode).toBe(403);
    });

    it('needs a session and catalog:write to edit or delete (#109)', async () => {
      const category = await created();
      const customer = await tokenFor('customer');
      for (const token of [undefined, customer]) {
        const headers = token === undefined ? {} : bearer(token);
        const edit = await app.inject({
          method: 'PATCH',
          url: `/admin/categories/${category.id}`,
          headers,
          payload: { version: 1, sortOrder: 9 },
        });
        const removal = await app.inject({
          method: 'DELETE',
          url: `/admin/categories/${category.id}?version=1`,
          headers,
        });
        const expected = token === undefined ? 401 : 403;
        expect([edit.statusCode, removal.statusCode]).toEqual([expected, expected]);
      }
      expect(await auditFor(category.id)).toHaveLength(1);
    });

    it('lets staff and admins manage the catalog', async () => {
      const admin = await tokenFor('admin');
      expect((await create({ name: { uk: unique('Адмін') } }, admin)).statusCode).toBe(201);
      expect((await create({ name: { uk: unique('Персонал') } })).statusCode).toBe(201);
    });
  });

  describe('POST /admin/categories', () => {
    it('creates a category with a slug from the Ukrainian name, and audits it', async () => {
      const response = await create({ name: { uk: 'Жіноче взуття', en: "Women's shoes" } });
      expect(response.statusCode).toBe(201);
      const category = adminCategorySchema.parse(response.json());
      expect(category).toMatchObject({ slug: 'zhinoche-vzuttia', parentId: null, version: 1 });
      expect(await auditFor(category.id)).toEqual([
        expect.objectContaining({ action: 'category.created', requestId: 'req-cat' }),
      ]);
    });

    it('answers 409 slug_taken, also for the slug of a deleted category', async () => {
      const slug = unique('taken');
      const first = await created({ slug });
      expect(code(await create({ name: { uk: 'Інша' }, slug }))).toBe('slug_taken');
      expect((await remove(first.id, first.version)).statusCode).toBe(204);
      expect(code(await create({ name: { uk: 'Ще одна' }, slug }))).toBe('slug_taken');
    });

    it('rejects an unknown parent, a name without letters and unknown fields', async () => {
      const unknown = await create({ name: { uk: 'Сирота' }, parentId: randomUUID() });
      expect(validationProblemSchema.parse(unknown.json()).errors[0]).toMatchObject({
        pointer: '/parentId',
        code: 'unknown_category',
      });
      const noLetters = await create({ name: { uk: '— !!! —' } });
      expect(validationProblemSchema.parse(noLetters.json()).errors[0]?.code).toBe('slug_required');
      expect((await create({ name: { uk: 'Х', de: 'X' } })).statusCode).toBe(400);
    });

    it('allows four levels and refuses a fifth', async () => {
      let parent = await created();
      for (let level = 2; level <= 4; level += 1) parent = await created({ parentId: parent.id });
      const fifth = await create({ name: { uk: 'П’ятий' }, parentId: parent.id });
      expect(fifth.statusCode).toBe(409);
      expect(code(fifth)).toBe('category_too_deep');
    });
  });

  describe('PATCH /admin/categories/{id}', () => {
    it('applies the changes, bumps the version and audits only what changed', async () => {
      const category = await created({ sortOrder: 1 });
      const response = await patch(category.id, {
        version: 1,
        name: { uk: 'Нова назва' },
        sortOrder: 1,
      });
      expect(response.statusCode).toBe(200);
      expect(adminCategorySchema.parse(response.json())).toMatchObject({
        name: { uk: 'Нова назва' },
        version: 2,
      });
      const [, updated] = await auditFor(category.id);
      expect(updated?.action).toBe('category.updated');
      expect(Object.keys(updated?.changes ?? {})).toEqual(['name']);
    });

    it('answers 409 stale_version for an edit based on an old version', async () => {
      const category = await created();
      expect((await patch(category.id, { version: 1, sortOrder: 5 })).statusCode).toBe(200);
      const stale = await patch(category.id, { version: 1, sortOrder: 6 });
      expect(stale.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(stale.json())).toMatchObject({
        code: 'stale_version',
        currentVersion: 2,
      });
    });

    it('lets only one of two edits based on the same version win', async () => {
      const category = await created();
      const responses = await Promise.all([
        patch(category.id, { version: 1, sortOrder: 10 }),
        patch(category.id, { version: 1, sortOrder: 20 }),
      ]);
      expect(responses.map((response) => response.statusCode).toSorted()).toEqual([200, 409]);
    });

    it('treats an edit that changes nothing as a no-op, whatever the key order', async () => {
      const category = await created({ name: { uk: 'Сумки', en: 'Bags' } });
      const response = await patch(category.id, { version: 1, name: { en: 'Bags', uk: 'Сумки' } });
      expect(adminCategorySchema.parse(response.json()).version).toBe(1);
      expect(await auditFor(category.id)).toHaveLength(1);
    });

    it('moves a category, and refuses moves into its own subtree or too deep', async () => {
      const top = await created();
      const child = await created({ parentId: top.id });
      const grandchild = await created({ parentId: child.id });

      expect(code(await patch(top.id, { version: 1, parentId: grandchild.id }))).toBe(
        'category_cycle',
      );

      // A three-level chain elsewhere: moving `top` (3 levels) under its bottom needs 6 levels.
      let other = await created();
      for (let level = 2; level <= 3; level += 1) other = await created({ parentId: other.id });
      expect(code(await patch(top.id, { version: 1, parentId: other.id }))).toBe(
        'category_too_deep',
      );

      const moved = await patch(grandchild.id, { version: 1, parentId: null });
      expect(adminCategorySchema.parse(moved.json())).toMatchObject({ parentId: null, version: 2 });
    });

    it('never lets two concurrent moves create a cycle, on one instance or across two', async () => {
      const pairs = await Promise.all(
        Array.from({ length: 10 }, async () => [await created(), await created()]),
      );
      // Half the pairs race inside one instance (the in-process queue), half across two
      // instances (only the database lock can serialize those). No answer may be a 500.
      await Promise.all(
        pairs.map(async ([first, second], index) => {
          if (first === undefined || second === undefined) throw new Error('Pair not created');
          const responses = await Promise.all([
            patch(first.id, { version: 1, parentId: second.id }),
            patch(
              second.id,
              { version: 1, parentId: first.id },
              index % 2 === 0 ? app : otherInstance,
            ),
          ]);
          const statuses = responses.map((response) => response.statusCode).toSorted();
          expect(statuses).toEqual([200, 409]);
        }),
      );
    });

    it('waits while another instance holds the tree lock, then proceeds', async () => {
      const category = await created();
      // Stands in for another API instance in the middle of a tree edit.
      const other = await database.pool.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT pg_advisory_xact_lock(hashtext($1))', [CATEGORY_TREE_LOCK]);
        const edit = patch(category.id, { version: 1, sortOrder: 3 });
        // The request is waiting for the lock: Postgres reports it, no sleep needed (#109).
        await waitForLockWait(database.pool);
        await other.query('COMMIT');
        expect((await edit).statusCode).toBe(200);
      } finally {
        // A no-op after COMMIT; after a failed assertion it frees the lock (#109).
        await other.query('ROLLBACK');
        other.release();
      }
    });

    it('refuses moving a category under a deleted parent (#109)', async () => {
      const parent = await created();
      expect((await remove(parent.id, 1)).statusCode).toBe(204);
      const child = await created();
      const response = await patch(child.id, { version: 1, parentId: parent.id });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors[0]).toMatchObject({
        pointer: '/parentId',
        code: 'unknown_category',
      });
    });

    it('answers 409 slug_taken when an edit takes a used slug (#109)', async () => {
      const first = await created();
      const second = await created();
      expect(code(await patch(second.id, { version: 1, slug: first.slug }))).toBe('slug_taken');
    });

    it('answers 404 for an unknown or deleted category', async () => {
      expect((await patch(randomUUID(), { version: 1, sortOrder: 1 })).statusCode).toBe(404);
      const category = await created();
      await remove(category.id, 1);
      expect((await patch(category.id, { version: 2, sortOrder: 1 })).statusCode).toBe(404);
    });
  });

  describe('DELETE /admin/categories/{id}', () => {
    it('soft-deletes an empty category, hides it from the list, and audits it', async () => {
      const category = await created();
      expect((await remove(category.id, 1)).statusCode).toBe(204);
      const list = adminCategoryListSchema.parse(
        (await app.inject({ method: 'GET', url: '/admin/categories', headers: bearer() })).json(),
      );
      expect(list.items.map((item) => item.id)).not.toContain(category.id);
      const [row] = await database.db
        .select()
        .from(categories)
        .where(eq(categories.id, category.id));
      expect(row?.deletedAt).not.toBeNull();
      expect((await auditFor(category.id)).map((entry) => entry.action)).toEqual([
        'category.created',
        'category.deleted',
      ]);
    });

    it('refuses a category with subcategories or products', async () => {
      const parent = await created();
      await created({ parentId: parent.id });
      expect(code(await remove(parent.id, 1))).toBe('category_not_empty');

      const withProduct = await created();
      await database.db.insert(products).values({
        categoryId: withProduct.id,
        slug: unique('product'),
        name: { uk: 'Товар' },
      });
      expect(code(await remove(withProduct.id, 1))).toBe('category_not_empty');
    });

    it('needs the current version', async () => {
      const category = await created();
      expect(code(await remove(category.id, 7))).toBe('stale_version');
      expect((await remove(category.id, 'abc')).statusCode).toBe(400);
    });
  });
});
