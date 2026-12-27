import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminContactLinksSchema,
  problemDetailsSchema,
  sessionSchema,
  storeContactLinksSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { ContactNetwork, Role } from '@shop/contracts';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { RefreshShopSettingsJob } from '../../src/catalog/refresh-shop.job.js';
import type { ShopRefresher } from '../../src/catalog/shop-refresher.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { envelopeOf, outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { shopSettings } from '../../src/settings/settings.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';
const URL = '/admin/contact-links';

describe('social media and messenger links (#685, real Postgres)', () => {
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

  const link = (network: ContactNetwork, value: string, hidden = false) => ({
    network,
    value,
    hidden,
  });
  const save = (links: object[], version = 1, who: { session: string } | null = admin) =>
    app.inject({
      method: 'PUT',
      url: URL,
      headers: who === null ? {} : { authorization: `Bearer ${who.session}` },
      payload: { version, links },
    });
  const inShop = async () =>
    storeContactLinksSchema.parse(
      (await app.inject({ method: 'GET', url: '/store/contact-links' })).json(),
    ).links;
  const events = () =>
    database.db.select().from(outboxEvents).where(eq(outboxEvents.eventType, 'settings.changed'));

  it('starts empty, for the shop and for the administrator', async () => {
    expect(await inShop()).toEqual([]);
    const response = await app.inject({
      method: 'GET',
      url: URL,
      headers: { authorization: `Bearer ${admin.session}` },
    });
    expect(response.json()).toEqual({ links: [], version: 1 });
  });

  it('stores the list as typed in order, and shows customers what is not hidden', async () => {
    const response = await save([
      link('telegram', '@shop_name'),
      link('instagram', 'instagram.com/shop?igsh=1'),
      link('tiktok', 'https://www.tiktok.com/@shop', true),
      link('viber', '050 123 45 67'),
    ]);
    expect(response.statusCode).toBe(200);
    expect(adminContactLinksSchema.parse(response.json())).toEqual({
      version: 2,
      links: [
        link('telegram', 'shop_name'),
        link('instagram', 'https://www.instagram.com/shop'),
        link('tiktok', 'https://www.tiktok.com/@shop', true),
        link('viber', '+380501234567'),
      ],
    });
    expect(await inShop()).toEqual([
      { network: 'telegram', url: 'https://t.me/shop_name' },
      { network: 'instagram', url: 'https://www.instagram.com/shop' },
      { network: 'viber', url: 'viber://chat?number=%2B380501234567' },
    ]);
  });

  it('is only for administrators', async () => {
    const links = [link('telegram', 'shop_name')];
    expect((await save(links, 1, null)).statusCode).toBe(401);
    for (const who of [staff, customer]) {
      expect((await save(links, 1, who)).statusCode).toBe(403);
      const read = await app.inject({
        method: 'GET',
        url: URL,
        headers: { authorization: `Bearer ${who.session}` },
      });
      expect(read.statusCode).toBe(403);
    }
    expect(await inShop()).toEqual([]);
  });

  it('names every value that is not of its network, and stores none of the list', async () => {
    const response = await save([
      link('instagram', 'https://evil.example/shop'),
      link('youtube', 'https://www.youtube.com/@shop'),
      link('telegram', 'no'),
      link('viber', '123'),
    ]);
    expect(response.statusCode).toBe(400);
    const { errors } = validationProblemSchema.parse(response.json());
    expect(errors.map(({ pointer, code }) => [pointer, code])).toEqual([
      ['/links/0/value', 'invalid_link'],
      ['/links/2/value', 'invalid_username'],
      ['/links/3/value', 'invalid_phone'],
    ]);
    expect(await inShop()).toEqual([]);
  });

  it('refuses a save based on an older list', async () => {
    expect((await save([link('telegram', 'shop_name')])).statusCode).toBe(200);
    const late = await save([link('telegram', 'other_name')]);
    expect(late.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(late.json())).toMatchObject({
      code: 'stale_version',
      currentVersion: 2,
    });
  });

  it('lets one of two first saves at once through', async () => {
    const both = await Promise.all([
      save([link('telegram', 'first_name')]),
      save([link('telegram', 'other_name')]),
    ]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(await inShop()).toHaveLength(1);
  });

  it('records who changed what, and tells the shop; the same list again does neither', async () => {
    const links = [link('telegram', 'shop_name')];
    await save(links);
    await save([], 2);
    const [row] = await database.db.select().from(shopSettings);
    const entries = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, row?.id ?? ''))
      .orderBy(asc(auditLog.createdAt));
    expect(entries.map(({ actorId, action, changes }) => [actorId, action, changes])).toEqual([
      [admin.id, 'settings.contact_links_changed', { links: { from: [], to: links } }],
      [admin.id, 'settings.contact_links_changed', { links: { from: links, to: [] } }],
    ]);
    expect(await events()).toHaveLength(2);

    const again = await save([], 3);
    expect(again.json()).toEqual({ links: [], version: 3 });
    expect(await events()).toHaveLength(2);
  });

  it('makes the shop forget its pages, while that is still of use', async () => {
    await save([link('telegram', 'shop_name')]);
    let forgotten = 0;
    const shop = {
      isUseful: (occurredAt: string) => occurredAt !== 'long ago',
      everything: () => {
        forgotten += 1;
        return Promise.resolve();
      },
    } as unknown as ShopRefresher;
    const job = new RefreshShopSettingsJob(shop);
    const [row] = await events();
    if (row === undefined) throw new Error('No event was written');
    expect(row.eventType).toBe(job.consumes.type);
    const envelope = job.schema.parse(envelopeOf(row));
    await job.handle(envelope);
    await job.handle({ ...envelope, occurredAt: 'long ago' });
    expect(forgotten).toBe(1);
  });
});
