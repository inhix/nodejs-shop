import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { problemDetailsSchema, sessionSchema } from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { desc } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { OpeningHoursService } from '../../src/settings/opening-hours.service.js';
import { shopSettings } from '../../src/settings/settings.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';
const URL = '/admin/opening-hours';

const day = { opens: '09:00', closes: '18:00' };
const HOURS = {
  week: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: null, sun: null },
  daysOff: [{ from: '2027-08-24', to: '2027-08-24' }],
};
const MONDAY_NOON = new Date('2027-01-04T10:00:00Z');
const SUNDAY_NOON = new Date('2027-01-03T10:00:00Z');

describe('opening hours (#820, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let admin: { id: string; session: string };
  let staff: { id: string; session: string };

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
    [admin, staff] = [await signIn('admin'), await signIn('staff')];
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(shopSettings);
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

  const headers = (who: { session: string } | null) =>
    who === null ? {} : { authorization: `Bearer ${who.session}` };
  const read = (who: { session: string } | null = admin) =>
    app.inject({ method: 'GET', url: URL, headers: headers(who) });
  const save = (hours: object, version = 1, who: { session: string } | null = admin) =>
    app.inject({ method: 'PUT', url: URL, headers: headers(who), payload: { version, hours } });

  it('has none at first, and then counts as open', async () => {
    expect((await read()).json()).toEqual({ hours: null, version: 1 });
    expect(await app.get(OpeningHoursService).openSince(SUNDAY_NOON)).not.toBeNull();
  });

  it('stores them, and knows when the shop is open', async () => {
    const saved = await save(HOURS);

    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ hours: HOURS, version: 2 });
    expect((await read()).json()).toEqual({ hours: HOURS, version: 2 });
    const service = app.get(OpeningHoursService);
    expect(await service.openSince(MONDAY_NOON)).toEqual(new Date('2027-01-04T07:00:00Z'));
    expect(await service.openSince(SUNDAY_NOON)).toBeNull();
    const [entry] = await database.db
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1);
    expect(entry).toMatchObject({
      actorId: admin.id,
      action: 'settings.opening_hours_changed',
    });
  });

  it('is only for administrators', async () => {
    expect((await read(null)).statusCode).toBe(401);
    expect((await save(HOURS, 1, null)).statusCode).toBe(401);
    expect((await read(staff)).statusCode).toBe(403);
    expect((await save(HOURS, 1, staff)).statusCode).toBe(403);
    expect(await database.db.select().from(shopSettings)).toEqual([]);
  });

  it.each([
    ['closing before opening', { week: { mon: { opens: '18:00', closes: '09:00' } } }],
    ['a time that does not exist', { week: { mon: { opens: '09:00', closes: '24:00' } } }],
    ['a day that does not exist', { daysOff: [{ from: '2027-02-30', to: '2027-02-30' }] }],
    [
      'days off that end before they start',
      { daysOff: [{ from: '2027-08-02', to: '2027-08-01' }] },
    ],
  ])('refuses %s', async (_case, change: { week?: object; daysOff?: object[] }) => {
    const hours = { ...HOURS, ...change, week: { ...HOURS.week, ...change.week } };
    expect((await save(hours)).statusCode).toBe(400);
    expect(await database.db.select().from(shopSettings)).toEqual([]);
  });

  it('refuses a save based on older hours', async () => {
    await save(HOURS);
    const late = await save({ ...HOURS, daysOff: [] });
    expect(late.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(late.json()).code).toBe('stale_version');
  });
});
