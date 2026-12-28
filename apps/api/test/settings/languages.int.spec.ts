import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminLanguagesSchema,
  SHOP_LOCALES,
  problemDetailsSchema,
  sessionSchema,
  storeLanguagesSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { shopSettings } from '../../src/settings/settings.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';
const URL = '/admin/languages';

describe('the languages of the shop (#729, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let admin: { id: string; session: string };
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
    [admin, staff, customer] = [
      await signIn('admin'),
      await signIn('staff'),
      await signIn('customer'),
    ];
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(shopSettings);
    await database.db.delete(outboxEvents).where(eq(outboxEvents.eventType, 'settings.changed'));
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

  const save = (off: string[], version = 1, who: { session: string } | null = admin) =>
    app.inject({
      method: 'PUT',
      url: URL,
      headers: who === null ? {} : { authorization: `Bearer ${who.session}` },
      payload: { version, off },
    });
  const read = (who: { session: string }) =>
    app.inject({ method: 'GET', url: URL, headers: { authorization: `Bearer ${who.session}` } });
  const inShop = async () =>
    storeLanguagesSchema.parse(
      (await app.inject({ method: 'GET', url: '/store/languages' })).json(),
    ).languages;

  it('has every language on until one is turned off, and on again', async () => {
    expect(await inShop()).toEqual([...SHOP_LOCALES]);
    expect((await read(admin)).json()).toEqual({ off: [], version: 1 });

    const off = await save(['en']);
    expect(off.statusCode).toBe(200);
    expect(adminLanguagesSchema.parse(off.json())).toEqual({ off: ['en'], version: 2 });
    expect(await inShop()).toEqual(SHOP_LOCALES.filter((locale) => locale !== 'en'));

    expect((await save([], 2)).statusCode).toBe(200);
    expect(await inShop()).toEqual([...SHOP_LOCALES]);
  });

  it('is only for administrators', async () => {
    expect((await save(['en'], 1, null)).statusCode).toBe(401);
    for (const who of [staff, customer]) {
      expect((await save(['en'], 1, who)).statusCode).toBe(403);
      expect((await read(who)).statusCode).toBe(403);
    }
    expect(await inShop()).toContain('en');
  });

  it('never turns Ukrainian off, and refuses an outdated save', async () => {
    expect((await save(['uk'])).statusCode).toBe(400);
    expect((await save(['en'])).statusCode).toBe(200);
    const late = await save([]);
    expect(late.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(late.json())).toMatchObject({
      code: 'stale_version',
      currentVersion: 2,
    });
    expect(await inShop()).not.toContain('en');
  });

  it('records who changed it and tells the shop; the same again does neither', async () => {
    await save(['en']);
    expect((await save(['en'], 2)).json()).toEqual({ off: ['en'], version: 2 });
    const [row] = await database.db.select().from(shopSettings);
    const entries = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, row?.id ?? ''));
    expect(entries.map(({ actorId, action, changes }) => [actorId, action, changes])).toEqual([
      [admin.id, 'settings.languages_changed', { off: { from: [], to: ['en'] } }],
    ]);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'settings.changed'));
    expect(events.map(({ payload }) => payload)).toEqual([{ key: 'languages_off' }]);
  });
});
