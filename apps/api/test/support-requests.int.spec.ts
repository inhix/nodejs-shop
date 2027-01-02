import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  problemDetailsSchema,
  sessionSchema,
  supportRequestCountSchema,
  supportRequestListSchema,
  supportRequestSchema,
} from '@shop/contracts';
import type { Role, SupportRequestStatus } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { auditLog } from '../src/platform/audit/audit.schema.js';
import { SupportMessagesService } from '../src/support/support-messages.service.js';
import { supportMessages, supportRequests } from '../src/support/support.schema.js';
import { hashPassword } from '../src/users/password.js';
import { users } from '../src/users/users.schema.js';
import { UNUSED_STORAGE } from './support/config.js';
import { startMigratedDatabase } from './support/postgres.js';
import type { MigratedDatabase } from './support/postgres.js';
import { pastSecondFactor } from './support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';
const LIST = '/admin/support-requests';
const DAY_MS = 24 * 60 * 60 * 1000;

const MESSAGE = {
  name: 'Олена Коваль',
  email: 'olena@example.com',
  message: 'Добрий день!\nЧи є цей льон у синьому кольорі?',
  orderNumber: 100_123,
  locale: 'uk' as const,
};

interface Person {
  readonly id: string;
  readonly session: string;
}

describe('requests to staff (#820, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let anna: Person;
  let borys: Person;
  let customer: Person;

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
    anna = await signIn('staff', 'Анна');
    borys = await signIn('admin', 'Борис');
    customer = await signIn('customer', 'Олена');
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(supportMessages);
  });

  async function signIn(role: Role, firstName: string): Promise<Person> {
    const email = `${role}-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName,
        lastName: 'Тест',
        role,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    const { token } = sessionSchema.parse(login.json());
    return {
      id: user?.id ?? '',
      session: role === 'customer' ? token : await pastSecondFactor(database.db, token),
    };
  }

  const headers = (who: Person | null) =>
    who === null ? {} : { authorization: `Bearer ${who.session}` };
  const get = (url: string, who: Person | null = anna) =>
    app.inject({ method: 'GET', url, headers: headers(who) });
  const change = (
    id: string,
    status: SupportRequestStatus,
    version: number,
    who: Person | null = anna,
  ) =>
    app.inject({
      method: 'PUT',
      url: `${LIST}/${id}/status`,
      headers: headers(who),
      payload: { version, status },
    });
  const list = async (query = '') =>
    supportRequestListSchema.parse((await get(LIST + query)).json());
  const waiting = async () =>
    supportRequestCountSchema.parse((await get(`${LIST}/count`)).json()).waiting;

  /** Sends a message as the contact form does; its request's ID. */
  async function receive(message: Partial<typeof MESSAGE> = {}): Promise<string> {
    await app.get(SupportMessagesService).receive({ ...MESSAGE, ...message });
    const requests = await database.db.select({ id: supportRequests.id }).from(supportRequests);
    return (
      requests
        .map(({ id }) => id)
        .sort()
        .at(-1) ?? ''
    );
  }

  it('makes a request of a message from the contact form', async () => {
    const sent = await app.inject({
      method: 'POST',
      url: '/store/support-messages',
      payload: MESSAGE,
    });
    expect(sent.statusCode).toBe(204);

    const { items } = await list();

    expect(items).toMatchObject([
      {
        kind: 'message',
        status: 'waiting',
        name: 'Олена Коваль',
        orderNumber: 100_123,
        excerpt: MESSAGE.message,
        assignee: null,
      },
    ]);
    expect(await waiting()).toBe(1);
    const [item] = items;
    expect(supportRequestSchema.parse((await get(`${LIST}/${item?.id ?? ''}`)).json())).toEqual({
      ...MESSAGE,
      id: item?.id,
      kind: 'message',
      status: 'waiting',
      version: 1,
      createdAt: item?.createdAt,
      assignee: null,
      doneAt: null,
    });
  });

  it('is taken, given back and finished, and the audit log knows by whom', async () => {
    const id = await receive();

    const taken = supportRequestSchema.parse((await change(id, 'taken', 1)).json());
    expect(taken).toMatchObject({
      status: 'taken',
      version: 2,
      assignee: { id: anna.id, name: 'Тест Анна' },
    });
    expect(await waiting()).toBe(0);
    expect((await list()).items).toHaveLength(1);

    const back = supportRequestSchema.parse((await change(id, 'waiting', 2)).json());
    expect(back).toMatchObject({ status: 'waiting', version: 3, assignee: null });

    const done = supportRequestSchema.parse((await change(id, 'done', 3, borys)).json());
    expect(done).toMatchObject({ status: 'done', assignee: { id: borys.id } });
    expect(done.doneAt).not.toBeNull();
    expect((await list()).items).toEqual([]);
    expect((await list('?state=done')).items.map((item) => item.id)).toEqual([id]);

    const entries = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(auditLog.id);
    expect(entries.map(({ actorId, changes }) => [actorId, changes])).toEqual([
      [
        anna.id,
        { status: { from: 'waiting', to: 'taken' }, assigneeId: { from: null, to: anna.id } },
      ],
      [
        anna.id,
        { status: { from: 'taken', to: 'waiting' }, assigneeId: { from: anna.id, to: null } },
      ],
      [
        borys.id,
        { status: { from: 'waiting', to: 'done' }, assigneeId: { from: null, to: borys.id } },
      ],
    ]);
  });

  it('opens a finished one again', async () => {
    const id = await receive();
    await change(id, 'done', 1);

    const again = supportRequestSchema.parse((await change(id, 'taken', 2)).json());

    expect(again).toMatchObject({ status: 'taken', doneAt: null });
  });

  it('lets one of two people who press at once take it', async () => {
    const id = await receive();

    const both = await Promise.all([change(id, 'taken', 1, anna), change(id, 'taken', 1, borys)]);

    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const refused = both.find(({ statusCode }) => statusCode === 409);
    expect(problemDetailsSchema.parse(refused?.json()).code).toBe('stale_version');
  });

  it('can be taken over from a colleague, and the same again changes nothing', async () => {
    const id = await receive();
    await change(id, 'taken', 1, anna);

    const over = supportRequestSchema.parse((await change(id, 'taken', 2, borys)).json());
    expect(over).toMatchObject({ version: 3, assignee: { id: borys.id } });

    const same = supportRequestSchema.parse((await change(id, 'taken', 3, borys)).json());
    expect(same.version).toBe(3);
  });

  it('lists the longest waiting first and the last done first, page by page', async () => {
    const ids = [await receive(), await receive(), await receive()];

    const first = await list('?limit=2');
    expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 2));
    const second = await list(`?limit=2&cursor=${first.nextCursor ?? ''}`);
    expect(second.items.map(({ id }) => id)).toEqual(ids.slice(2));
    expect(second.nextCursor).toBeNull();

    for (const id of ids) await change(id, 'done', 1);
    const done = await list('?state=done&limit=2');
    expect(done.items.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    const rest = await list(`?state=done&limit=2&cursor=${done.nextCursor ?? ''}`);
    expect(rest.items.map(({ id }) => id)).toEqual([ids[0]]);
  });

  it('shows only the beginning of a long message in the list', async () => {
    await receive({ message: 'а'.repeat(3_000) });
    expect((await list()).items[0]?.excerpt).toHaveLength(200);
  });

  it('is only for staff', async () => {
    const id = await receive();
    // The code, too: without the permission's check, the missing second factor would answer 403.
    for (const [who, status, code] of [
      [null, 401, 'unauthenticated'],
      [customer, 403, 'forbidden'],
    ] as const) {
      for (const url of [LIST, `${LIST}/count`, `${LIST}/${id}`]) {
        expect(problemDetailsSchema.parse((await get(url, who)).json())).toMatchObject({
          status,
          code,
        });
      }
      const refused = problemDetailsSchema.parse((await change(id, 'taken', 1, who)).json());
      expect(refused).toMatchObject({ status, code });
    }
    expect(await waiting()).toBe(1);
  });

  it('answers 404 for one that is not there', async () => {
    expect((await get(`${LIST}/${randomUUID()}`)).statusCode).toBe(404);
    expect((await change(randomUUID(), 'taken', 1)).statusCode).toBe(404);
  });

  it('goes with its message after 90 days', async () => {
    const [old] = await database.db
      .insert(supportMessages)
      .values({ ...MESSAGE, id: sql`uuidv7(${-91 * DAY_MS} * interval '1 millisecond')` })
      .returning({ id: supportMessages.id });
    await database.db.insert(supportRequests).values({ kind: 'message', messageId: old?.id ?? '' });
    const recent = await receive();

    expect(await app.get(SupportMessagesService).deleteOld(10)).toBe(1);

    expect((await list()).items.map(({ id }) => id)).toEqual([recent]);
  });
});
