import { readFileSync } from 'node:fs';

import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseConfig } from '../../src/config/config.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { FIRST_SYNC_JOB_ID } from '../../src/shipping/shipping.module.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import { createWorker } from '../../src/worker/worker-bootstrap.js';
import type { StartedWorker } from '../../src/worker/worker-bootstrap.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { composeImage } from '../support/images.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const NOVA_POSHTA = 'https://novaposhta.test';

const warehouses = JSON.parse(
  readFileSync(new URL('../fixtures/nova-poshta/warehouses-page.json', import.meta.url), 'utf8'),
) as { data: { CityRef: string; CityDescription: string; SettlementAreaDescription: string }[] };

/** One page of real points, and a city for each of them. */
const POINTS = { ...warehouses, info: { totalCount: warehouses.data.length } };
const cityRows = [...new Map(warehouses.data.map((row) => [row.CityRef, row])).values()].map(
  (row) => ({
    Ref: row.CityRef,
    Description: row.CityDescription,
    AreaDescription: row.SettlementAreaDescription,
  }),
);
const CITIES = { ...warehouses, data: cityRows, info: { totalCount: cityRows.length } };

describe('worker start with an empty directory (#241, decision 8)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let novaPoshta: SetupServer;
  let worker: StartedWorker;
  const calls: string[] = [];

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    novaPoshta = setupServer(
      http.post(`${NOVA_POSHTA}/v2.0/json/`, async ({ request }) => {
        const body = (await request.json()) as { calledMethod: string };
        calls.push(body.calledMethod);
        return HttpResponse.json(body.calledMethod === 'getCities' ? CITIES : POINTS);
      }),
    );
    novaPoshta.listen({ onUnhandledFrame: 'error' });
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: database.url,
      REDIS_URL: `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`,
      NOVA_POSHTA_API_KEY: 'np-test-key',
      NOVA_POSHTA_API_URL: NOVA_POSHTA,
    });
    worker = await createWorker(config, { healthPort: 0, drainDelaySeconds: 1 });
  });

  afterAll(async () => {
    await worker.app.close();
    novaPoshta.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  it('queues one first sync, which fills the directory', async () => {
    const queue = worker.app.get(JobRunner).queue('shipping');
    // Wait for the whole job: cities are activated in its last step, after the points are stored.
    await expect
      .poll(async () => (await queue.getJob(FIRST_SYNC_JOB_ID))?.finishedOn !== undefined, {
        timeout: 20_000,
      })
      .toBe(true);
    const job = await queue.getJob(FIRST_SYNC_JOB_ID);
    expect(job?.name).toBe('shipping.sync_directory');
    expect(job?.failedReason).toBeUndefined();
    expect(calls).toEqual(['getCities', 'getWarehouses']);
    expect(await database.db.select().from(pickupPoints)).toHaveLength(warehouses.data.length);
    const active = await database.db
      .select()
      .from(deliveryCities)
      .where(eq(deliveryCities.isActive, true));
    expect(active.length).toBeGreaterThan(0);
  });

  it('schedules the sync nightly at 03:00 Kyiv time, waiting waybills and tracking', async () => {
    const schedulers = await worker.app.get(JobRunner).queue('shipping').getJobSchedulers();
    expect(
      schedulers
        .map(({ key, every, pattern, tz }) => ({ key, every, pattern, tz }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    ).toEqual([
      // #470: waybills still waiting, every 15 minutes.
      { key: 'shipping.retry_waybills', every: 15 * 60 * 1000, pattern: undefined, tz: undefined },
      {
        key: 'shipping.sync_directory',
        every: undefined,
        pattern: '0 3 * * *',
        tz: 'Europe/Kyiv',
      },
      // #253: parcels checked every 2 hours.
      {
        key: 'shipping.track_parcels',
        every: undefined,
        pattern: '0 */2 * * *',
        tz: 'Europe/Kyiv',
      },
    ]);
  });
});
