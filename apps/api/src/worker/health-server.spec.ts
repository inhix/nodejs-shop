import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import type { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { JobRunner } from '../platform/queue/job-runner.js';
import type { RedisClient } from '../redis/redis.module.js';
import { RELAY_STALE_AFTER_MS, WorkerHealthServer } from './health-server.js';

interface Up {
  readonly postgres: boolean;
  readonly redis: boolean;
  readonly workers: boolean;
  /** Schedules Redis lacks; undefined: Redis does not answer. */
  readonly missing?: readonly string[] | undefined;
  /** Milliseconds since the relay's last good pass; undefined: none yet. */
  readonly sinceRelay?: number | undefined;
}

const ALL_UP: Up = { postgres: true, redis: true, workers: true, missing: [], sinceRelay: 1_000 };

/** Fakes for what readiness depends on; each can be up or down. */
function server(up: Up) {
  const pool = {
    query: () => (up.postgres ? Promise.resolve() : Promise.reject(new Error('down'))),
  } as unknown as Pool;
  const redis = {
    ping: () => (up.redis ? Promise.resolve('PONG') : Promise.reject(new Error('down'))),
  } as unknown as RedisClient;
  const runner = {
    isRunning: () => up.workers,
    missingSchedules: () =>
      up.missing === undefined ? Promise.reject(new Error('down')) : Promise.resolve(up.missing),
  } as unknown as JobRunner;
  const relay = { sinceLastSuccessMs: () => up.sinceRelay } as unknown as OutboxRelay;
  return new WorkerHealthServer(pool, redis, runner, relay);
}

describe('worker readiness', () => {
  it('is ok when everything is up', async () => {
    expect(await server(ALL_UP).readiness()).toEqual({
      status: 'ok',
      checks: { postgres: 'up', redis: 'up', workers: 'up', schedules: 'up', relay: 'up' },
    });
  });

  // Unlike the API, the worker is useless without Redis, so Redis down is not "degraded".
  it.each([
    ['Postgres is down', { ...ALL_UP, postgres: false }, 'postgres'],
    ['Redis is down', { ...ALL_UP, redis: false }, 'redis'],
    ['the workers are down', { ...ALL_UP, workers: false }, 'workers'],
    [
      'a schedule is missing (#183 I1)',
      { ...ALL_UP, missing: ['orders.expire_unpaid'] },
      'schedules',
    ],
    ['the schedules cannot be read', { ...ALL_UP, missing: undefined }, 'schedules'],
    ['the relay has not passed yet', { ...ALL_UP, sinceRelay: undefined }, 'relay'],
    ['the relay is stuck (#183 I5)', { ...ALL_UP, sinceRelay: RELAY_STALE_AFTER_MS }, 'relay'],
  ] as const)('is unavailable when %s', async (_name, up, check) => {
    const readiness = await server(up).readiness();
    expect(readiness.status).toBe('unavailable');
    expect(readiness.checks[check]).toBe('down');
  });

  it('still counts the relay up just inside the limit', async () => {
    const readiness = await server({ ...ALL_UP, sinceRelay: RELAY_STALE_AFTER_MS - 1 }).readiness();
    expect(readiness.checks.relay).toBe('up');
  });
});
