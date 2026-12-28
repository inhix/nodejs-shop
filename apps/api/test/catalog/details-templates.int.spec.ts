import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  detailsTemplateListSchema,
  detailsTemplateSchema,
  problemDetailsSchema,
  sessionSchema,
} from '@shop/contracts';
import type { DetailsTemplate, Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { detailsTemplates } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const URL = '/admin/details-templates';
const FIELDS = [{ uk: 'Плетіння', en: 'Weave' }, { uk: 'Країна' }];

describe('templates for product details (#719, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: string;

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
    staff = await tokenFor('staff');
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(detailsTemplates);
  });

  async function tokenFor(role: Role): Promise<string> {
    const email = `${role}@example.com`;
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
    return pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path = '',
    payload?: Record<string, unknown>,
    token: string | null = staff,
  ) {
    const headers = token === null ? {} : { authorization: `Bearer ${token}` };
    return app.inject({ method, url: `${URL}${path}`, headers, ...(payload && { payload }) });
  }

  async function created(name: string): Promise<DetailsTemplate> {
    const response = await call('POST', '', { name, fields: FIELDS });
    expect(response.statusCode).toBe(201);
    return detailsTemplateSchema.parse(response.json());
  }

  const names = async () =>
    detailsTemplateListSchema.parse((await call('GET')).json()).items.map(({ name }) => name);

  const problem = (response: { statusCode: number; json: () => unknown }) => [
    response.statusCode,
    problemDetailsSchema.parse(response.json()).code,
  ];

  it('is for staff only: 401 without a session, 403 for customers, on every route', async () => {
    const { id } = await created('Льон');
    const customer = await tokenFor('customer');
    for (const [token, status] of [
      [null, 401],
      [customer, 403],
    ] as const) {
      const answers = await Promise.all([
        call('GET', '', undefined, token),
        call('POST', '', { name: 'Чуже', fields: FIELDS }, token),
        call('PATCH', `/${id}`, { version: 1, name: 'Чуже' }, token),
        call('DELETE', `/${id}?version=1`, undefined, token),
      ]);
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([status, status, status, status]);
    }
    expect(await names()).toEqual(['Льон']);
  });

  it('keeps the names of the fields in their order, and records who did what', async () => {
    const template = await created('Льон');
    expect(template).toMatchObject({ name: 'Льон', fields: FIELDS, version: 1 });
    await created('Бавовна');
    expect(await names()).toEqual(['Бавовна', 'Льон']);

    const fields = [{ uk: 'Усадка' }];
    const updated = await call('PATCH', `/${template.id}`, { version: 1, name: 'Льон 2', fields });
    expect(updated.json()).toMatchObject({ name: 'Льон 2', fields, version: 2 });
    // The same again changes nothing.
    const again = await call('PATCH', `/${template.id}`, { version: 2, name: 'Льон 2', fields });
    expect(again.json()).toMatchObject({ version: 2 });
    expect((await call('DELETE', `/${template.id}?version=2`)).statusCode).toBe(204);
    expect(await names()).toEqual(['Бавовна']);

    const log = await database.db
      .select({ action: auditLog.action, changes: auditLog.changes })
      .from(auditLog)
      .where(eq(auditLog.entityId, template.id))
      .orderBy(auditLog.id);
    expect(log).toMatchObject([
      { action: 'details_template.created' },
      { action: 'details_template.updated', changes: { name: { from: 'Льон', to: 'Льон 2' } } },
      { action: 'details_template.deleted', changes: { fields: { from: fields, to: null } } },
    ]);
  });

  it('refuses a name that is taken, in any case of its letters', async () => {
    await created('Льон');
    const other = await created('Бавовна');
    const taken = [409, 'details_template_taken'];
    expect(problem(await call('POST', '', { name: 'льон', fields: FIELDS }))).toEqual(taken);
    expect(problem(await call('PATCH', `/${other.id}`, { version: 1, name: 'ЛЬОН' }))).toEqual(
      taken,
    );
  });

  it('refuses a change based on an older version, and one that is gone', async () => {
    const { id } = await created('Льон');
    await call('PATCH', `/${id}`, { version: 1, name: 'Інша' });
    const stale = [409, 'stale_version'];
    expect(problem(await call('PATCH', `/${id}`, { version: 1, name: 'Третя' }))).toEqual(stale);
    expect(problem(await call('DELETE', `/${id}?version=1`))).toEqual(stale);
    expect((await call('PATCH', `/${randomUUID()}`, { version: 1 })).statusCode).toBe(404);
    expect((await call('DELETE', `/${randomUUID()}?version=1`)).statusCode).toBe(404);
  });

  it('refuses a template without fields, with one twice, with too many or with a value', async () => {
    for (const fields of [
      [],
      [{ uk: 'Країна' }, { uk: ' країна' }],
      Array.from({ length: 21 }, (_, index) => ({ uk: `Поле ${String(index)}` })),
      [{ uk: 'Країна', value: 'Україна' }],
    ]) {
      expect((await call('POST', '', { name: 'Льон', fields })).statusCode).toBe(400);
    }
    expect(await names()).toEqual([]);
  });
});
