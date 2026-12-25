import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminHiddenSearchSchema,
  adminSearchesSchema,
  problemDetailsSchema,
  sessionSchema,
  storePopularSearchesSchema,
  storeProductListSchema,
  storeSuggestionsSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import {
  categories,
  hiddenSearches,
  products,
  productVariants,
  searchCounts,
} from '../../src/catalog/catalog.schema.js';
import {
  PopularSearchesService,
  searchVisitorKey,
} from '../../src/catalog/popular-searches.service.js';
import { SEARCH_CLEANUP_BATCH, SearchCleanupJob } from '../../src/catalog/search-cleanup.job.js';
import { parseConfig } from '../../src/config/config.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { RateLimiter } from '../../src/http/rate-limit/rate-limiter.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { AuditService } from '../../src/platform/audit/audit.service.js';
import { REDIS_CLIENT } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { composeImage } from '../support/images.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple 42';

describe('popular searches (#395, ADR 0035, real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let app: NestFastifyApplication;
  let client: RedisClient;
  let staff: string;
  let customer: string;

  async function startApp(redisUrl: string) {
    const instance = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: redisUrl,
      }),
    );
    await instance.init();
    await instance.getHttpAdapter().getInstance().ready();
    return instance;
  }

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    app = await startApp(redis.getConnectionUrl());
    client = app.get<RedisClient>(REDIS_CLIENT);
    await vi.waitFor(() => {
      expect(client.isReady).toBe(true);
    }, 10_000);

    const [category] = await database.db
      .insert(categories)
      .values({ name: { uk: 'Льон' }, slug: 'lon' })
      .returning({ id: categories.id });
    for (const [index, uk] of ['Льон білий 100001', 'Льон синій'].entries()) {
      const [product] = await database.db
        .insert(products)
        .values({
          categoryId: category?.id ?? '',
          name: { uk },
          slug: `lon-${String(index)}`,
          status: 'active',
        })
        .returning({ id: products.id });
      await database.db.insert(productVariants).values({
        productId: product?.id ?? '',
        sku: `LON-${String(index)}`,
        priceAmount: 1_000,
        currency: 'UAH',
        attributes: {},
      });
    }
    // The words the texts below are made of: a text with any other word is never shown.
    const [satin] = await database.db
      .insert(products)
      .values({
        categoryId: category?.id ?? '',
        name: { uk: 'Сатин', en: 'Linen' },
        description: {
          uk: "М'яка жовто-блакитна тканина у смужку: рідкісне, рідкісний, давнє, небілений. А1 а2 а3 а4",
        },
        slug: 'satyn',
        status: 'active',
      })
      .returning({ id: products.id });
    await database.db.insert(productVariants).values({
      productId: satin?.id ?? '',
      sku: 'SATYN',
      priceAmount: 1_000,
      currency: 'UAH',
      attributes: {},
    });
    await database.db.insert(products).values([
      { categoryId: category?.id ?? '', name: { uk: 'Чернетка' }, slug: 'draft' },
      {
        categoryId: category?.id ?? '',
        name: { uk: 'Видалений' },
        slug: 'deleted',
        status: 'active',
        deletedAt: new Date(),
      },
    ]);
    await database.db.insert(categories).values([
      { name: { uk: 'Скатертини' }, slug: 'tablecloths' },
      { name: { uk: 'Колишня' }, slug: 'former', deletedAt: new Date() },
    ]);
    staff = await signIn('staff');
    customer = await signIn('customer');
  });

  afterAll(async () => {
    await app.close();
    await Promise.allSettled([database.stop(), redis.stop()]);
  });

  beforeEach(async () => {
    await client.flushAll();
    await database.db.delete(searchCounts);
    await database.db.delete(hiddenSearches);
  });

  async function signIn(role: Role): Promise<string> {
    const email = `${role}-${randomUUID()}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Ліна',
      lastName: 'Мельник',
      role,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  const search = async (query: string, ip = '203.0.113.1', target = app) => {
    const response = await target.inject({
      method: 'GET',
      url: `/store/products?${query}`,
      remoteAddress: ip,
    });
    expect(response.statusCode).toBe(200);
  };
  const q = (text: string) => `q=${encodeURIComponent(text)}`;
  const counts = async () =>
    (await database.db.select().from(searchCounts)).map(
      ({ query, locale, searches }) => `${locale}:${query}:${String(searches)}`,
    );
  /** A count is written after the answer: waits for the marker search that follows the others. */
  async function settled(): Promise<string[]> {
    await search(q('lon-1'), '203.0.113.250');
    await vi.waitFor(async () => {
      expect(await counts()).toContain('uk:lon-1:1');
    });
    return (await counts()).filter((row) => row !== 'uk:lon-1:1').sort();
  }

  /** `searches` searches for the text, `daysAgo`. */
  async function past(query: string, searches: number, daysAgo = 0, locale: 'uk' | 'en' = 'uk') {
    await database.db.insert(searchCounts).values({
      query,
      searches,
      locale,
      day: sql`(now() AT TIME ZONE 'UTC')::date - ${daysAgo}::int`,
    });
  }

  async function popular(locale = 'uk'): Promise<string[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/store/popular-searches?locale=${locale}`,
    });
    expect(response.statusCode).toBe(200);
    return storePopularSearchesSchema.parse(response.json()).items;
  }

  async function suggested(text: string): Promise<string[]> {
    const response = await app.inject({ method: 'GET', url: `/store/suggestions?${q(text)}` });
    expect(response.statusCode).toBe(200);
    return storeSuggestionsSchema.parse(response.json()).searches;
  }

  const as = (session: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${session}` },
      ...(payload !== undefined && { payload }),
    });

  describe('counting', () => {
    it('counts each visitor once per text and language, whatever the letter case', async () => {
      await search(q('Льон'));
      await search(q('  льон '));
      await search(`${q('ЛЬОН')}&sort=price_asc`);
      await search(q('льон'), '203.0.113.2');
      await search(`${q('льон')}&locale=en`);
      expect(await settled()).toEqual(['en:льон:1', 'uk:льон:2']);
    });

    it('counts nothing for no results, personal text, or a list without a search', async () => {
      await search(q('щщщщ'));
      await search(q('льон 100001'));
      await search('category=lon');
      expect(await settled()).toEqual([]);
    });

    it('counts a search once, not each page of its results', async () => {
      const first = await app.inject({
        method: 'GET',
        url: `/store/products?${q('льон')}&limit=1`,
      });
      const { nextCursor } = storeProductListSchema.parse(first.json());
      expect(nextCursor).not.toBeNull();
      await search(`${q('льон')}&limit=1&cursor=${nextCursor ?? ''}`, '203.0.113.4');
      expect(await settled()).toEqual(['uk:льон:1']);
    });

    it('counts a word with any of the three apostrophes as one', async () => {
      await search(q("м'яка"));
      await search(q('М’яка'), '203.0.113.2');
      await search(q('мʼяка'), '203.0.113.3');
      // The same visitor again, with another one.
      await search(q('мʼяка'));
      expect(await settled()).toEqual(["uk:м'яка:3"]);
    });

    it('stores the day of a search, and no other time', async () => {
      const { rows } = await database.db.execute(sql`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_name = 'search_counts' ORDER BY column_name`);
      expect(rows.map((row) => row.name)).toEqual(['day', 'locale', 'query', 'searches']);
    });

    it('keeps no address, text or time in Redis, and a visitor for as long as the count', async () => {
      await search(q('льон'), '203.0.113.77');
      await settled();
      const seen = await client.keys('search-seen:*');
      expect(seen).toHaveLength(2);
      for (const key of seen) {
        expect(key).toMatch(/^search-seen:[\w-]{43}$/);
        expect(await client.get(key)).toBe('1');
        // Until the day that this day's count is no longer used (`давнє` below). At midnight, so
        // that the code does not tell when the search was made.
        const day = 24 * 60 * 60;
        const expires = await client.expireTime(key);
        expect(expires % day).toBe(0);
        expect(expires / day - Math.floor(Date.now() / 1000 / day)).toBe(30);
      }
      // The hourly limit's key as well (#425 N15): a code, not the address.
      const limits = await client.keys('ratelimit:counted-search-ip:*');
      expect(limits.length).toBeGreaterThan(0);
      for (const key of limits) expect(key).toMatch(/^ratelimit:counted-search-ip:[\w-]{43}$/);
    });

    it('stops counting one visitor after 30 texts in an hour', async () => {
      const service = app.get(PopularSearchesService);
      const { limit } = RATE_LIMITS.countedSearchesPerIp;
      expect(limit).toBe(30);
      for (let index = 0; index < limit + 8; index += 1) {
        await service.count({ q: `льон ${String(index)}`, locale: 'uk', ip: '203.0.113.9' });
      }
      expect(await counts()).toHaveLength(limit);
      // Past the limit nothing is remembered either: Redis is shared with the job queues.
      expect(await client.keys('search-seen:*')).toHaveLength(limit);
    });

    it('counts a visitor once when the same search comes many times at once', async () => {
      const service = app.get(PopularSearchesService);
      const search = { q: 'льон', locale: 'uk', ip: '203.0.113.9' } as const;
      await Promise.all(Array.from({ length: 5 }, () => service.count(search)));
      expect(await counts()).toEqual(['uk:льон:1']);
    });

    it('makes the codes with the secret key, so an address cannot be guessed from them', async () => {
      const search = { q: 'льон', locale: 'uk', ip: '203.0.113.9' } as const;
      await app.get(PopularSearchesService).count(search);
      const otherKey = new PopularSearchesService(
        database.db,
        client,
        app.get(RateLimiter),
        app.get(AuditService),
        searchVisitorKey(Buffer.alloc(32, 7).toString('base64')),
      );
      await otherKey.count(search);
      expect(await client.keys('search-seen:*')).toHaveLength(2);
    });

    it('does not use up the limit with repeats of one text', async () => {
      const service = app.get(PopularSearchesService);
      for (let index = 0; index <= RATE_LIMITS.countedSearchesPerIp.limit; index += 1) {
        await service.count({ q: 'льон', locale: 'uk', ip: '203.0.113.9' });
      }
      await service.count({ q: 'сатин', locale: 'uk', ip: '203.0.113.9' });
      expect((await counts()).sort()).toEqual(['uk:льон:1', 'uk:сатин:1']);
    });

    it('counts nothing without Redis, and the search still works', async () => {
      const without = await startApp('redis://127.0.0.1:1');
      try {
        await search(q('льон'), '203.0.113.3', without);
        await without
          .get(PopularSearchesService)
          .count({ q: 'льон', locale: 'uk', ip: '203.0.113.3' });
        expect(await counts()).toEqual([]);
      } finally {
        await without.close();
      }
    });
  });

  describe('showing', () => {
    it('shows at most 5 texts with 5 searches in 30 days, most searched first', async () => {
      await past('рідкісне', 4);
      await past('давнє', 50, 30);
      await past('сатин', 3, 29);
      await past('сатин', 2);
      await past('льон', 9);
      await past('linen', 9, 0, 'en');
      expect(await popular()).toEqual(['льон', 'сатин']);
      expect(await popular('en')).toEqual(['linen']);

      for (const text of ['а1', 'а2', 'а3', 'а4']) await past(text, 7);
      expect(await popular()).toEqual(['льон', 'а1', 'а2', 'а3', 'а4']);
    });

    it('shows only texts whose every word is in the catalog', async () => {
      await past('льон синій', 9);
      await past('льон, синій!', 8);
      await past("м'яка тканина", 7);
      await past('жовто-блакитна', 6);
      await past('скатертини', 5);
      // Each found a fabric, by the typo tolerance or by its start.
      await past('льон синій фуфло', 20);
      await past('льон синій kupy.ua', 20);
      await past('льон син', 20);
      await past('***', 20);
      // Customers cannot see these.
      await past('чернетка', 20);
      await past('видалений', 20);
      await past('колишня', 20);
      const shown = ['льон синій', 'льон, синій!', "м'яка тканина", 'жовто-блакитна', 'скатертини'];
      expect(await popular()).toEqual(shown);
      const staffList = adminSearchesSchema.parse(
        (await as(staff, 'GET', '/admin/searches')).json(),
      );
      expect(staffList.popular.map((row) => row.query)).toEqual(shown);
      expect(await suggested('льон')).toEqual(['льон синій', 'льон, синій!']);
    });

    it('suggests up to 3 with a word starting like the text, but not the text itself', async () => {
      await past('льон', 9);
      await past('білий льон', 8);
      await past('льон у смужку', 7);
      await past('льон небілений', 6);
      await past('льон рідкісний', 1);
      await past('льон синій', 20, 0, 'en');
      await past('сатин', 9);
      expect(await suggested('льо')).toEqual(['льон', 'білий льон', 'льон у смужку']);
      expect(await suggested('ЛЬОН')).toEqual(['білий льон', 'льон у смужку', 'льон небілений']);
      // A wildcard is only a character.
      expect(await suggested('%%')).toEqual([]);
    });
  });

  describe('staff', () => {
    it('hides a text from customers in both languages, and shows it again', async () => {
      await past('льон', 9);
      await past('льон', 6, 0, 'en');
      const list = async () =>
        adminSearchesSchema.parse((await as(staff, 'GET', '/admin/searches')).json());
      expect((await list()).popular).toEqual([
        { query: 'льон', locale: 'uk', searches: 9 },
        { query: 'льон', locale: 'en', searches: 6 },
      ]);

      const response = await as(staff, 'POST', '/admin/searches/hidden', { query: ' ЛЬОН ' });
      expect(response.statusCode).toBe(200);
      const hidden = adminHiddenSearchSchema.parse(response.json());
      expect(hidden.query).toBe('льон');
      const again = await as(staff, 'POST', '/admin/searches/hidden', { query: 'льон' });
      expect(again.json()).toEqual(hidden);
      expect(await popular()).toEqual([]);
      expect(await popular('en')).toEqual([]);
      expect(await suggested('ль')).toEqual([]);
      expect(await list()).toEqual({ popular: [], hidden: [hidden] });

      const url = `/admin/searches/hidden/${hidden.id}`;
      expect((await as(staff, 'DELETE', url)).statusCode).toBe(204);
      expect(await popular()).toEqual(['льон']);
      const missing = await as(staff, 'DELETE', url);
      expect(missing.statusCode).toBe(404);
      expect(problemDetailsSchema.parse(missing.json()).code).toBe('not_found');

      const audited = await database.db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, hidden.id));
      expect(audited.map((row) => row.action).sort()).toEqual(['search.hidden', 'search.shown']);
    });

    it('hides a text whatever its punctuation, and shows all its spellings again', async () => {
      const list = async () =>
        adminSearchesSchema.parse((await as(staff, 'GET', '/admin/searches')).json());
      const spellings = ['льон синій', 'льон синій!', 'льон-синій', '«льон»  синій'];
      for (const text of spellings) await past(text, 9);
      await past('льон', 8);
      const hide = async (query: string) =>
        adminHiddenSearchSchema.parse(
          (await as(staff, 'POST', '/admin/searches/hidden', { query })).json(),
        );
      const hidden = await hide('Льон, синій');
      expect(await popular()).toEqual(['льон']);
      expect(await hide('льон синій?')).toEqual(hidden);

      // Hidden twice before spellings were compared.
      await database.db.insert(hiddenSearches).values({ query: 'льон синій.' });
      expect((await list()).hidden).toHaveLength(2);
      const shown = await as(staff, 'DELETE', `/admin/searches/hidden/${hidden.id}`);
      expect(shown.statusCode).toBe(204);
      expect((await list()).hidden).toEqual([]);
      expect(await popular()).toHaveLength(5);
      const audited = await database.db
        .select({ changes: auditLog.changes })
        .from(auditLog)
        .where(eq(auditLog.action, 'search.shown'));
      expect(audited.map((row) => row.changes)).toEqual(
        expect.arrayContaining([
          { query: { from: 'льон, синій', to: null } },
          { query: { from: 'льон синій.', to: null } },
        ]),
      );
    });

    it('keeps a text hidden that was hidden with another apostrophe', async () => {
      await past("м'яка", 9);
      await database.db.insert(hiddenSearches).values({ query: 'м’яка' });
      expect(await popular()).toEqual([]);
    });

    it.each([
      ['GET', '/admin/searches', undefined],
      ['POST', '/admin/searches/hidden', { query: 'льон' }],
      ['DELETE', `/admin/searches/hidden/${randomUUID()}`, undefined],
    ] as const)('%s %s: 401 without a session, 403 for a customer', async (method, url, body) => {
      const anonymous = await app.inject({
        method,
        url,
        ...(body !== undefined && { payload: body }),
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await as(customer, method, url, body)).statusCode).toBe(403);
    });
  });

  it('deletes counts older than 90 days, however many', async () => {
    await past('на межі', 1, 90);
    await database.db.insert(searchCounts).values(
      Array.from({ length: SEARCH_CLEANUP_BATCH + 1 }, (_, index) => ({
        query: `старе ${String(index)}`,
        locale: 'uk' as const,
        searches: 1,
        day: sql`(now() AT TIME ZONE 'UTC')::date - 91`,
      })),
    );
    await new SearchCleanupJob(database.db).handle();
    expect(await counts()).toEqual(['uk:на межі:1']);
  });
});
