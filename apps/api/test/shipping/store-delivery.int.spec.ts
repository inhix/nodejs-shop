import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  deliveryCityListSchema,
  pickupPointListSchema,
  problemDetailsSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { PickupPointKind } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { searchKey } from '../../src/shipping/search-key.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('storefront delivery picker (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  const city: Record<'kyiv' | 'kyivets' | 'kivertsi' | 'kamianske' | 'closed', string> = {
    kyiv: '',
    kivertsi: '',
    kyivets: '',
    kamianske: '',
    closed: '',
  };

  async function addCity(name: string, active: boolean): Promise<string> {
    const [row] = await database.db
      .insert(deliveryCities)
      .values({
        carrier: 'nova_poshta',
        providerRef: randomUUID(),
        name,
        region: 'Київська',
        searchKey: searchKey(name),
        isActive: active,
        lastSeenAt: new Date(),
      })
      .returning({ id: deliveryCities.id });
    if (row === undefined) throw new Error('city not inserted');
    return row.id;
  }

  async function addPoint(
    cityId: string,
    number: string,
    address: string,
    { kind = 'branch', active = true }: { kind?: PickupPointKind | null; active?: boolean } = {},
  ): Promise<void> {
    await database.db.insert(pickupPoints).values({
      cityId,
      carrier: 'nova_poshta',
      providerRef: randomUUID(),
      kind,
      number,
      name: `${kind === 'locker' ? 'Поштомат' : 'Відділення'} №${number}: ${address}`,
      shortAddress: address,
      searchKey: searchKey(`${number} ${address}`),
      postalCode: '01001',
      latitude: 50.45,
      longitude: 30.52,
      maxWeightKg: kind === 'locker' ? 20 : 1100,
      schedule: { Monday: '08:00-21:00' },
      providerType: 'type-ref',
      providerCategory: kind === 'locker' ? 'Postomat' : 'Branch',
      providerStatus: 'Working',
      isActive: active,
      lastSeenAt: new Date(),
    });
  }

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

    city.kyiv = await addCity('Київ', true);
    city.kyivets = await addCity('Київець', true);
    // Before Київ by name, after it by points: shows the order is by points.
    city.kivertsi = await addCity('Кибинці', true);
    city.kamianske = await addCity('Кам’янське', true);
    city.closed = await addCity('Київське', false);
    // Kyiv: numbers that sort wrongly as text (1, 2, 10, 101), a locker, an inactive point.
    await addPoint(city.kyiv, '10', 'Київ, вул. Хрещатик, 22');
    await addPoint(city.kyiv, '2', 'Київ, вул. Пирогівський шлях, 135');
    await addPoint(city.kyiv, '101', 'Київ, просп. Перемоги, 12');
    await addPoint(city.kyiv, '1', 'Київ, вул. Січових Стрільців, 1');
    await addPoint(city.kyiv, '48446', 'Київ, вул. Хрещатик, 5', { kind: 'locker' });
    await addPoint(city.kyiv, '3', 'Київ, вул. Закрита, 1', { active: false });
    await addPoint(city.kyivets, '1', 'Київець, вул. Шевченка, 1');
    await addPoint(city.kivertsi, '1', 'Кибинці, вул. Грушевського, 1');
    await addPoint(city.kamianske, '1', 'Кам’янське, вул. Сво_бода%, 1');
    await addPoint(city.closed, '1', 'Київське, вул. Тиха, 1', { active: false });
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function get(url: string) {
    const response = await app.inject({ method: 'GET', url });
    return { status: response.statusCode, body: response.json<unknown>() };
  }

  describe('GET /store/delivery/cities', () => {
    it('finds cities by the start of their name, most points first', async () => {
      const { status, body } = await get(`/store/delivery/cities?q=${encodeURIComponent('ки')}`);
      expect(status).toBe(200);
      const list = deliveryCityListSchema.parse(body);
      // Київ has five points; the other two one each, then by name.
      expect(list.items.map((item) => item.name)).toEqual(['Київ', 'Кибинці', 'Київець']);
      expect(list.items[0]).toEqual({ id: city.kyiv, name: 'Київ', region: 'Київська' });
    });

    it('ignores case and the apostrophe style', async () => {
      for (const q of ["КАМ'Я", 'кам’я', 'камʼя']) {
        const { body } = await get(`/store/delivery/cities?q=${encodeURIComponent(q)}`);
        expect(deliveryCityListSchema.parse(body).items.map((item) => item.id)).toEqual([
          city.kamianske,
        ]);
      }
    });

    it('never returns a city without an active point', async () => {
      const { body } = await get(`/store/delivery/cities?q=${encodeURIComponent('Київс')}`);
      expect(deliveryCityListSchema.parse(body).items).toEqual([]);
    });

    it('matches the start of the name only, with LIKE wildcards taken literally', async () => {
      for (const q of ['иїв', '%%', '__']) {
        const { body } = await get(`/store/delivery/cities?q=${encodeURIComponent(q)}`);
        expect(deliveryCityListSchema.parse(body).items).toEqual([]);
      }
    });

    it('returns at most `limit` cities, with no cursor', async () => {
      const { body } = await get(`/store/delivery/cities?q=${encodeURIComponent('ки')}&limit=1`);
      expect(body).toEqual({ items: [{ id: city.kyiv, name: 'Київ', region: 'Київська' }] });
    });

    it.each([
      ['q missing', ''],
      ['q too short', '?q=%D0%BA'],
      ['limit above 20', '?q=%D0%BA%D0%B8&limit=21'],
      ['an unknown parameter', '?q=%D0%BA%D0%B8&cursor=abc'],
    ])('refuses %s with 400', async (_case, query) => {
      const { status, body } = await get(`/store/delivery/cities${query}`);
      expect(status).toBe(400);
      validationProblemSchema.parse(body);
    });
  });

  describe('GET /store/delivery/points', () => {
    async function numbers(query: string): Promise<string[]> {
      const { status, body } = await get(`/store/delivery/points?cityId=${city.kyiv}${query}`);
      expect(status).toBe(200);
      return pickupPointListSchema.parse(body).items.map((item) => item.number);
    }

    it('lists a city’s active points in number order', async () => {
      expect(await numbers('')).toEqual(['1', '2', '10', '101', '48446']);
    });

    it('returns the fields the picker needs and nothing of the carrier’s', async () => {
      const { body } = await get(`/store/delivery/points?cityId=${city.kyiv}&limit=1`);
      const [first] = pickupPointListSchema.parse(body).items;
      expect(Object.keys(first ?? {}).sort()).toEqual([
        'id',
        'kind',
        'latitude',
        'longitude',
        'maxWeightKg',
        'name',
        'number',
        'postalCode',
        'schedule',
        'shortAddress',
      ]);
      expect(first).toMatchObject({
        kind: 'branch',
        number: '1',
        shortAddress: 'Київ, вул. Січових Стрільців, 1',
        schedule: { Monday: '08:00-21:00' },
      });
    });

    it('pages through the points with a cursor, in the same order', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '' : `&cursor=${cursor}`;
        const { body } = await get(`/store/delivery/points?cityId=${city.kyiv}&limit=2${query}`);
        const page = pickupPointListSchema.parse(body);
        seen.push(...page.items.map((item) => item.number));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(seen).toEqual(['1', '2', '10', '101', '48446']);
    });

    it('filters by kind, and leaves lockers out for cash on delivery', async () => {
      expect(await numbers('&kind=locker')).toEqual(['48446']);
      expect(await numbers('&cod=true')).toEqual(['1', '2', '10', '101']);
      expect(await numbers('&cod=false')).toEqual(['1', '2', '10', '101', '48446']);
      expect(await numbers('&kind=locker&cod=true')).toEqual([]);
    });

    it('finds points by the start of their number or of a word of the address', async () => {
      expect(await numbers('&q=10')).toEqual(['10', '101']);
      expect(await numbers(`&q=${encodeURIComponent('хрещ')}`)).toEqual(['10', '48446']);
      // "12" is the house number in "Перемоги, 12".
      expect(await numbers('&q=12')).toEqual(['101']);
      expect(await numbers(`&q=${encodeURIComponent('рещатик')}`)).toEqual([]);
    });

    it('takes LIKE wildcards in q literally', async () => {
      const url = `/store/delivery/points?cityId=${city.kamianske}&q=`;
      const found = async (q: string) =>
        pickupPointListSchema.parse((await get(url + encodeURIComponent(q))).body).items.length;
      expect(await found('сво_бода%')).toBe(1);
      expect(await found('сво_')).toBe(1);
      expect(await found('с_о')).toBe(0);
      expect(await found('%')).toBe(0);
    });

    it('answers 404 for an unknown city or one without active points', async () => {
      for (const cityId of [randomUUID(), city.closed]) {
        const { status, body } = await get(`/store/delivery/points?cityId=${cityId}`);
        expect(status).toBe(404);
        expect(problemDetailsSchema.parse(body)).toMatchObject({ code: 'not_found' });
      }
    });

    it.each([
      ['cityId missing', ''],
      ['cityId not a UUID', '?cityId=kyiv'],
      ['an unknown kind', `?cityId=${randomUUID()}&kind=courier`],
      ['cod not true or false', `?cityId=${randomUUID()}&cod=yes`],
    ])('refuses %s with 400', async (_case, query) => {
      const { status, body } = await get(`/store/delivery/points${query}`);
      expect(status).toBe(400);
      validationProblemSchema.parse(body);
    });

    it('refuses a forged cursor with 400 at /cursor', async () => {
      const forged = Buffer.from(JSON.stringify({ length: 'x' })).toString('base64url');
      const { status, body } = await get(
        `/store/delivery/points?cityId=${city.kyiv}&cursor=${forged}`,
      );
      expect(status).toBe(400);
      expect(validationProblemSchema.parse(body).errors[0]).toMatchObject({ pointer: '/cursor' });
    });
  });

  it('searches through the new indexes, without scanning the tables', async () => {
    const plans = await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const plan = async (query: ReturnType<typeof sql>) =>
        JSON.stringify((await tx.execute(sql`EXPLAIN (FORMAT JSON) ${query}`)).rows);
      return {
        cities: await plan(
          sql`SELECT id FROM delivery_cities WHERE is_active AND search_key LIKE ${'ки%'}`,
        ),
        points: await plan(
          sql`SELECT id FROM pickup_points WHERE city_id = ${city.kyiv} AND is_active ORDER BY length(number), number, id`,
        ),
      };
    });
    expect(plans.cities).toContain('delivery_cities_search_key_idx');
    expect(plans.points).toContain('pickup_points_active_city_number_idx');
  });
});
