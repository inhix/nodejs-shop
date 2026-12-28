import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  currentUserSchema,
  problemDetailsSchema,
  sessionSchema,
  userSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { Session } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';

describe('PATCH /me (real Postgres, #400)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let counter = 0;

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
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  async function registered(): Promise<Session> {
    counter += 1;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      // Its own IP: the sign-up limit must not decide these tests (#95).
      remoteAddress: `10.8.0.${String(counter)}`,
      payload: {
        email: `profile${String(counter)}@example.com`,
        password: PASSWORD,
        firstName: 'Ірина',
        lastName: 'Шевченко',
      },
    });
    return sessionSchema.parse(response.json());
  }

  const patch = (session: Session, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: '/me',
      headers: { authorization: `Bearer ${session.token}` },
      payload,
    });

  async function me(session: Session) {
    const response = await app.inject({
      url: '/me',
      headers: { authorization: `Bearer ${session.token}` },
    });
    return currentUserSchema.parse(response.json());
  }

  it('starts without a patronymic and a phone', async () => {
    const session = await registered();
    expect(session.user).toMatchObject({ paternalName: null, phone: null });
  });

  it('changes the name, patronymic and phone, which /me and the next sign-in answer', async () => {
    const session = await registered();
    const response = await patch(session, {
      firstName: ' Олена ',
      lastName: 'Коваль',
      paternalName: 'Іванівна',
      phone: '050 123 45 67',
    });
    expect(response.statusCode).toBe(200);
    const changed = {
      ...session.user,
      firstName: 'Олена',
      lastName: 'Коваль',
      paternalName: 'Іванівна',
      phone: '+380501234567',
    };
    expect(userSchema.parse(response.json())).toEqual(changed);
    expect(await me(session)).toMatchObject(changed);
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: session.user.email, password: PASSWORD },
    });
    expect(sessionSchema.parse(login.json()).user).toEqual(changed);
  });

  it('changes the language alone, and only to one there is (#729)', async () => {
    const session = await registered();
    const { id } = session.user;
    await database.db.update(users).set({ role: 'staff' }).where(eq(users.id, id));
    const staff = sessionSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: session.user.email, password: PASSWORD },
        })
      ).json(),
    );
    // Before the second factor too: the page that asks for the code is in this language.
    expect(await me(staff)).toMatchObject({ locale: 'uk', secondFactor: 'setup_required' });

    const response = await patch(staff, { locale: 'ru' });

    expect(response.statusCode).toBe(200);
    expect(await me(staff)).toMatchObject({ ...staff.user, locale: 'ru' });
    expect(await database.db.select().from(auditLog).where(eq(auditLog.entityId, id))).toEqual([]);
    expect((await patch(staff, { locale: 'de' })).statusCode).toBe(400);
    expect(await me(staff)).toMatchObject({ locale: 'ru' });
    const anonymous = await app.inject({ method: 'PATCH', url: '/me', payload: { locale: 'uk' } });
    expect(anonymous.statusCode).toBe(401);
  });

  it('records a new name of staff, never the phone (#477 V8)', async () => {
    const session = await registered();
    const { id } = session.user;
    const entries = () => database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    await patch(session, { firstName: 'Олена' });
    expect(await entries()).toEqual([]);

    await database.db.update(users).set({ role: 'staff' }).where(eq(users.id, id));
    // A new role needs a new session.
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: session.user.email, password: PASSWORD },
    });
    const staff = sessionSchema.parse(login.json());
    expect((await patch(staff, { firstName: 'Олена', phone: '0501234567' })).statusCode).toBe(200);
    expect(await entries()).toEqual([]);
    await patch(staff, { firstName: 'Олена', lastName: 'Коваль', phone: '0671112233' });
    expect(await entries()).toEqual([
      expect.objectContaining({
        action: 'user.renamed',
        entityType: 'user',
        actorId: id,
        changes: { lastName: { from: 'Шевченко', to: 'Коваль' } },
      }),
    ]);
  });

  it('keeps the fields left out, and null removes the optional ones', async () => {
    const session = await registered();
    await patch(session, { paternalName: 'Іванівна', phone: '0501234567' });
    expect((await patch(session, { firstName: 'Олена' })).json()).toMatchObject({
      firstName: 'Олена',
      lastName: 'Шевченко',
      paternalName: 'Іванівна',
      phone: '+380501234567',
    });
    expect((await patch(session, { paternalName: null, phone: null })).json()).toMatchObject({
      firstName: 'Олена',
      paternalName: null,
      phone: null,
    });
  });

  it('answers an empty change with the user as they are', async () => {
    const session = await registered();
    const response = await patch(session, {});
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(session.user);
  });

  it.each(['044 123 45 67', '+48 512 345 678', 'call me'])(
    'refuses the phone %j and saves nothing',
    async (phone) => {
      const session = await registered();
      const response = await patch(session, { firstName: 'Олена', phone });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toMatchObject([
        { in: 'body', pointer: '/phone', code: 'invalid_phone' },
      ]);
      expect(await me(session)).toMatchObject({ firstName: 'Ірина', phone: null });
    },
  );

  it.each([
    { firstName: '  ' },
    { lastName: null },
    { email: 'other@example.com' },
    { role: 'admin' },
    { emailVerified: true },
    { id: '01a2a45b-96f8-7ea6-8ab0-9069d36e12b8', firstName: 'Олена' },
  ])('refuses %j', async (body) => {
    const session = await registered();
    const response = await patch(session, body);
    expect(response.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('validation_error');
    expect((await me(session)).firstName).toBe('Ірина');
  });

  it.each(['evil.example', 'http://evil.example/', 'Олена 0501234567', '---'])(
    'refuses the name %j in every field, and at sign-up (#476 U4)',
    async (name) => {
      const session = await registered();
      const names = { firstName: name, lastName: name, paternalName: name };
      const response = await patch(session, names);
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toMatchObject(
        Object.keys(names).map((field) => ({ in: 'body', pointer: `/${field}`, code: 'custom' })),
      );
      expect(await me(session)).toMatchObject(session.user);

      const signUp = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: 'names@example.com',
          password: PASSWORD,
          firstName: name,
          lastName: name,
        },
      });
      expect(signUp.statusCode).toBe(400);
      expect(validationProblemSchema.parse(signUp.json()).errors).toMatchObject([
        { pointer: '/firstName', code: 'custom' },
        { pointer: '/lastName', code: 'custom' },
      ]);
    },
  );

  it('lets an account with an older name sign in and save its other fields (#476 U4)', async () => {
    const { user } = await registered();
    const old = { firstName: 'Olena K.', lastName: 'shop2.example' };
    await database.db.update(users).set(old).where(eq(users.id, user.id));
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: user.email, password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const session = sessionSchema.parse(login.json());

    // The storefront's form sends every field, changed or not.
    const saved = await patch(session, { ...old, paternalName: 'Іванівна', phone: '0501234567' });
    expect(saved.statusCode).toBe(200);
    expect(await me(session)).toMatchObject({ ...old, phone: '+380501234567' });
    // Moved to another field, it is a new name there.
    expect((await patch(session, { firstName: old.lastName })).statusCode).toBe(400);
    expect((await patch(session, { firstName: 'Олена' })).statusCode).toBe(200);
  });

  it('changes only the signed-in user, and two accounts may share a phone', async () => {
    const [one, other] = [await registered(), await registered()];
    expect((await patch(one, { firstName: 'Олена', phone: '0671112233' })).statusCode).toBe(200);
    expect(await me(other)).toMatchObject(other.user);
    expect((await patch(other, { phone: '0671112233' })).statusCode).toBe(200);
    expect((await me(one)).phone).toBe('+380671112233');
  });

  it('refuses a request without a session, or with an ended one', async () => {
    const session = await registered();
    const anonymous = await app.inject({ method: 'PATCH', url: '/me', payload: { phone: null } });
    expect(anonymous.statusCode).toBe(401);
    await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: `Bearer ${session.token}` },
    });
    expect((await patch(session, { firstName: 'Олена' })).statusCode).toBe(401);
  });

  it('the database refuses a phone that is not E.164', async () => {
    const { user } = await registered();
    await expect(
      database.db.update(users).set({ phone: '0501234567' }).where(eq(users.id, user.id)),
    ).rejects.toMatchObject({ cause: { constraint: 'users_phone_e164' } });
  });
});
