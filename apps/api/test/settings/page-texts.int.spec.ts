import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminContactDetailsSchema,
  adminHomePageSchema,
  adminInfoLineSchema,
  adminTextPageSchema,
  pageVersionDetailSchema,
  pageVersionListSchema,
  problemDetailsSchema,
  sessionSchema,
  START_TEXTS_PATH,
  storeContactDetailsSchema,
  storeHomePageSchema,
  storeTextPageSchema,
  TEXT_PAGES,
  validationProblemSchema,
} from '@shop/contracts';
import type { HomeText, Role, StartTexts } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { pageVersions, shopSettings } from '../../src/settings/settings.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';

const fact = { title: 'Факт', text: 'текст', short: 'Факт', shortText: 'текст' };
const step = { title: 'Крок', text: 'текст' };
const homeText = (title: string): HomeText => ({
  label: 'Тканини',
  title,
  intro: 'Вступ',
  description: 'Опис',
  facts: { cut: fact, sample: fact, delivery: fact },
  print: { title: 'Друк', text: 'Скоро', steps: { file: step, fabric: step, length: step } },
});
const page = (text: string) => ({ title: 'Сторінка', text });
const START: StartTexts = {
  home: { texts: { uk: homeText('Тканини'), en: homeText('Fabric') }, printing: true },
  pages: Object.fromEntries(
    TEXT_PAGES.map((name) => [name, { texts: { uk: page('Текст'), en: page('Text') } }]),
  ) as StartTexts['pages'],
  contactDetails: { phone: '+380440000000', email: 'shop@example.com', hours: { uk: 'Пн–Пт' } },
};

describe('texts of the pages (#734, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let storefront: Server;
  let storefrontAnswers: boolean;
  let admin: { id: string; session: string };
  let staff: { id: string; session: string };
  let customer: { id: string; session: string };

  beforeAll(async () => {
    storefront = createServer((request, response) => {
      const found = storefrontAnswers && request.url === START_TEXTS_PATH;
      response.writeHead(found ? 200 : 503).end(found ? JSON.stringify(START) : undefined);
    });
    await new Promise<void>((resolve) => storefront.listen(0, '127.0.0.1', resolve));
    const { port } = storefront.address() as AddressInfo;
    database = await startMigratedDatabase();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        STOREFRONT_URL: `http://127.0.0.1:${String(port)}`,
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
    await new Promise((resolve) => storefront.close(resolve));
  });

  beforeEach(async () => {
    storefrontAnswers = true;
    await database.db.delete(pageVersions);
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

  const call = (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    payload?: object,
    who: { session: string } | null = admin,
  ) =>
    app.inject({
      method,
      url,
      headers: who === null ? {} : { authorization: `Bearer ${who.session}` },
      ...(payload !== undefined && { payload }),
    });
  const save = (texts: object, version = 1, more: object = {}) =>
    call('PUT', '/admin/pages/offer', { version, texts, ...more });
  const saved = async (...args: Parameters<typeof save>) => {
    const response = await save(...args);
    expect(response.statusCode).toBe(200);
    return adminTextPageSchema.parse(response.json());
  };
  const inShop = async (locale: string) =>
    storeTextPageSchema.parse((await call('GET', `/store/pages/offer?locale=${locale}`)).json())
      .page;
  const versions = async () =>
    pageVersionListSchema.parse((await call('GET', '/admin/page-versions/offer')).json()).items;

  it('starts with what the shop shows, which customers get from the storefront', async () => {
    const offer = adminTextPageSchema.parse((await call('GET', '/admin/pages/offer')).json());
    expect(offer).toEqual({ ...START.pages.offer, outdated: [], version: 1, savedAt: null });
    const home = adminHomePageSchema.parse((await call('GET', '/admin/home-page')).json());
    expect(home).toEqual({ ...START.home, outdated: [], version: 1, savedAt: null });
    expect(await inShop('uk')).toBeNull();
    expect((await call('GET', '/store/home-page')).json()).toEqual({ page: null });
    expect(await versions()).toEqual([]);
  });

  it('is only for administrators', async () => {
    const body = { version: 1, texts: { uk: page('Нове') } };
    const requests = [
      ['GET', '/admin/home-page'],
      ['PUT', '/admin/home-page', { version: 1, ...START.home }],
      ['GET', '/admin/pages/offer'],
      ['PUT', '/admin/pages/offer', body],
      ['GET', '/admin/page-versions/offer'],
      ['GET', '/admin/page-versions/offer/1'],
      ['POST', '/admin/page-versions/offer/restore', { version: 1, restore: 1 }],
      ['GET', '/admin/contact-details'],
      [
        'PUT',
        '/admin/contact-details',
        { version: 1, phone: '0501234567', email: 'a@example.com', hours: { uk: 'Пн' } },
      ],
      ['GET', '/admin/info-line'],
      ['PUT', '/admin/info-line', { version: 1, shown: true, text: { uk: 'Рядок' }, link: null }],
    ] as const;
    for (const [method, url, payload] of requests) {
      expect((await call(method, url, payload, null)).statusCode, url).toBe(401);
      expect((await call(method, url, payload, staff)).statusCode, url).toBe(403);
      expect((await call(method, url, payload, customer)).statusCode, url).toBe(403);
    }
    expect(await versions()).toEqual([]);
  });

  it('shows customers a saved page in their language, else in Ukrainian', async () => {
    await saved({ uk: page('Нова оферта'), en: page('New offer') });
    expect(await inShop('en')).toEqual({
      language: 'en',
      languages: ['uk', 'en'],
      text: page('New offer'),
    });
    expect(await inShop('ru')).toMatchObject({ language: 'uk', text: page('Нова оферта') });
    expect((await call('GET', '/store/pages/privacy')).json()).toEqual({ page: null });
  });

  it('saves the front page, with the part about printing off', async () => {
    const texts = { uk: homeText('Льон') };
    const response = await call('PUT', '/admin/home-page', { version: 1, texts, printing: false });
    expect(response.statusCode).toBe(200);
    const shown = storeHomePageSchema.parse(
      (await call('GET', '/store/home-page?locale=ru')).json(),
    );
    expect(shown.page).toEqual({
      language: 'uk',
      languages: ['uk'],
      text: homeText('Льон'),
      printing: false,
    });
  });

  it('keeps every version, the shop’s first texts too, with who saved it', async () => {
    await saved({ uk: page('Друга') });
    await saved({ uk: page('Третя') }, 2);
    expect((await versions()).map(({ version, authorName }) => [version, authorName])).toEqual([
      [3, 'User Test'],
      [2, 'User Test'],
      [1, null],
    ]);
    const first = await call('GET', '/admin/page-versions/offer/1');
    expect(pageVersionDetailSchema.parse(first.json()).texts).toEqual([
      { language: 'uk', field: 'title', text: 'Сторінка' },
      { language: 'uk', field: 'text', text: 'Текст' },
      { language: 'en', field: 'title', text: 'Сторінка' },
      { language: 'en', field: 'text', text: 'Text' },
    ]);
    expect((await call('GET', '/admin/page-versions/offer/4')).statusCode).toBe(404);
  });

  it('brings an earlier version back as a new one', async () => {
    const restore = (version: number, which: number) =>
      call('POST', '/admin/page-versions/offer/restore', { version, restore: which });
    expect((await restore(1, 1)).statusCode).toBe(404);
    await saved({ uk: page('Друга') });
    expect((await restore(1, 1)).statusCode).toBe(409);
    const response = await restore(2, 1);
    expect([response.statusCode, response.json()]).toEqual([200, { version: 3 }]);
    expect(await inShop('en')).toMatchObject({ text: page('Text') });
    expect(await versions()).toHaveLength(3);
  });

  it('marks a translation the Ukrainian text left behind, until it is changed or checked', async () => {
    const [en, ru] = [page('Text'), page('Русский')];
    // The first save already counts from what the shop showed.
    expect(await saved({ uk: page('2'), en, ru })).toMatchObject({ outdated: ['en'] });
    expect(await saved({ uk: page('3'), en, ru }, 2)).toMatchObject({ outdated: ['en', 'ru'] });
    const typo = { uk: page('3'), en: page('New'), ru };
    expect(await saved(typo, 3)).toMatchObject({ outdated: ['ru'], version: 4 });
    expect(await saved(typo, 4)).toMatchObject({ outdated: ['ru'], version: 4 });
    expect(await saved(typo, 4, { checked: ['ru'] })).toMatchObject({ outdated: [], version: 5 });
    // Customers keep the translation all the time.
    expect(await inShop('ru')).toMatchObject({ language: 'ru' });
  });

  it('refuses a save based on an older version, and one of two first saves at once', async () => {
    const both = await Promise.all([save({ uk: page('Одна') }), save({ uk: page('Друга') })]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const late = await save({ uk: page('Пізня') });
    expect(late.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(late.json())).toMatchObject({
      code: 'stale_version',
      currentVersion: 2,
    });
    expect(await versions()).toHaveLength(2);
  });

  it('records who saved, and tells the shop; the same page again does neither', async () => {
    const texts = { uk: page('Нове') };
    await saved(texts);
    expect(await saved(texts, 2)).toMatchObject({ version: 2 });
    const [row] = await database.db.select().from(pageVersions).where(eq(pageVersions.version, 2));
    const entries = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, row?.id ?? ''));
    expect(entries).toMatchObject([
      {
        actorId: admin.id,
        action: 'settings.page_saved',
        changes: { page: { to: 'offer' }, version: { from: 1, to: 2 } },
      },
    ]);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'settings.changed'));
    expect(events.map(({ payload }) => payload)).toEqual([{ key: 'page_texts' }]);
  });

  it('says so when the storefront gives no start texts; edited pages do not need it', async () => {
    await saved({ uk: page('Нове') });
    storefrontAnswers = false;
    expect((await call('GET', '/admin/pages/offer')).statusCode).toBe(200);
    const response = await call('GET', '/admin/pages/privacy');
    expect(response.statusCode).toBe(503);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('start_texts_unavailable');
  });

  it('keeps the shop’s phone in one form, with the email and the hours', async () => {
    const url = '/admin/contact-details';
    const before = adminContactDetailsSchema.parse((await call('GET', url)).json());
    expect(before).toEqual({ ...START.contactDetails, version: 1 });
    expect((await call('GET', '/store/contact-details')).json()).toEqual({ details: null });

    const details = { email: 'new@example.com', hours: { uk: 'Щодня', en: 'Daily' } };
    const wrong = await call('PUT', url, { ...details, version: 1, phone: '12345' });
    expect(wrong.statusCode).toBe(400);
    expect(validationProblemSchema.parse(wrong.json()).errors).toMatchObject([
      { pointer: '/phone', code: 'invalid_phone' },
    ]);
    const response = await call('PUT', url, { ...details, version: 1, phone: '(044) 123-45-67' });
    expect(response.json()).toEqual({ ...details, version: 2, phone: '+380441234567' });
    const shown = storeContactDetailsSchema.parse(
      (await call('GET', '/store/contact-details')).json(),
    );
    expect(shown.details).toEqual({ ...details, phone: '+380441234567' });
  });

  it('shows a line above the header, with a link to a page of the shop only (#735)', async () => {
    const url = '/admin/info-line';
    const inStore = async () => (await call('GET', '/store/info-line')).json<unknown>();
    expect((await call('GET', url)).json()).toEqual({
      shown: false,
      text: null,
      link: null,
      version: 1,
    });
    expect(await inStore()).toEqual({ line: null });

    const line = { shown: true, text: { uk: 'Доставка по Україні', en: 'Delivery' } };
    const elsewhere = await call('PUT', url, {
      ...line,
      version: 1,
      link: 'https://other.example/',
    });
    expect(elsewhere.statusCode).toBe(400);
    expect(validationProblemSchema.parse(elsewhere.json()).errors).toMatchObject([
      { pointer: '/link', code: 'not_shop_page' },
    ]);
    const empty = await call('PUT', url, { version: 1, shown: true, text: null, link: null });
    expect(empty.statusCode).toBe(400);
    expect(await inStore()).toEqual({ line: null });

    const saved = await call('PUT', url, { ...line, version: 1, link: '/en/delivery-payment' });
    expect(adminInfoLineSchema.parse(saved.json())).toEqual({
      ...line,
      link: '/delivery-payment',
      version: 2,
    });
    expect(await inStore()).toEqual({ line: { text: line.text, link: '/delivery-payment' } });
    const [event] = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'settings.changed'));
    expect(event?.payload).toEqual({ key: 'info_line' });
    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'settings.info_line_changed'));
    expect(entry?.actorId).toBe(admin.id);

    expect((await call('PUT', url, { ...line, version: 1, link: null })).statusCode).toBe(409);
    // Turned off, it keeps its text for the next time.
    const off = await call('PUT', url, { ...line, version: 2, shown: false, link: null });
    expect(off.json()).toMatchObject({ shown: false, text: line.text });
    expect(await inStore()).toEqual({ line: null });
  });
});
