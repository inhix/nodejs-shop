import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import type { JobRunner } from '../platform/queue/job-runner.js';
import type { RedisClient } from '../redis/redis.module.js';
import { WorkerHealthServer } from './health-server.js';

/** Fakes for the three things readiness depends on; each can be up or down. */
function server(up: { postgres: boolean; redis: boolean; workers: boolean }) {
  const pool = {
    query: () => (up.postgres ? Promise.resolve() : Promise.reject(new Error('down'))),
  } as unknown as Pool;
  const redis = {
    ping: () => (up.redis ? Promise.resolve('PONG') : Promise.reject(new Error('down'))),
  } as unknown as RedisClient;
  const runner = { isRunning: () => up.workers } as unknown as JobRunner;
  return new WorkerHealthServer(pool, redis, runner);
}

describe('worker readiness', () => {
  it('is ok when Postgres, Redis and the workers are all up', async () => {
    expect(await server({ postgres: true, redis: true, workers: true }).readiness()).toEqual({
      status: 'ok',
      checks: { postgres: 'up', redis: 'up', workers: 'up' },
    });
  });

  // Unlike the API, the worker is useless without Redis, so Redis down is not "degraded".
  it.each([
    ['Postgres', { postgres: false, redis: true, workers: true }, 'postgres'],
    ['Redis', { postgres: true, redis: false, workers: true }, 'redis'],
    ['the workers', { postgres: true, redis: true, workers: false }, 'workers'],
  ] as const)('is unavailable when %s is down', async (_name, up, check) => {
    const readiness = await server(up).readiness();
    expect(readiness.status).toBe('unavailable');
    expect(readiness.checks[check]).toBe('down');
  });
});
