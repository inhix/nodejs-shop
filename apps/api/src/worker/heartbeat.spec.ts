import { afterEach, describe, expect, it, vi } from 'vitest';

import { HEARTBEAT_TTL_S } from '../platform/queue/worker-heartbeat.js';
import type { RedisClient } from '../redis/redis.module.js';
import type { WorkerReadiness } from './health-server.js';
import { HEARTBEAT_EVERY_MS, WorkerHeartbeat } from './heartbeat.js';

function heartbeat(readiness: () => Promise<WorkerReadiness>) {
  const set = vi.fn(() => Promise.resolve('OK'));
  return { set, it: new WorkerHeartbeat({ readiness }, { set } as unknown as RedisClient) };
}

const ready = (status: WorkerReadiness['status']) => () =>
  Promise.resolve({ status } as WorkerReadiness);

describe('WorkerHeartbeat', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves signs of life that end by themselves, until the worker stops', async () => {
    vi.useFakeTimers();
    const { set, it } = heartbeat(ready('ok'));
    it.start();
    await vi.advanceTimersByTimeAsync(2 * HEARTBEAT_EVERY_MS);
    expect(set).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledWith('worker:heartbeat', expect.any(String), {
      expiration: { type: 'EX', value: HEARTBEAT_TTL_S },
    });
    it.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(2 * HEARTBEAT_EVERY_MS);
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('leaves none when the worker runs but does no work', async () => {
    const { set, it } = heartbeat(ready('unavailable'));
    await it.beat();
    expect(set).not.toHaveBeenCalled();
  });

  it('survives a failed check', async () => {
    const { it } = heartbeat(() => Promise.reject(new Error('x')));
    await expect(it.beat()).resolves.toBeUndefined();
  });

  it('may miss a few signs before anybody is told', () => {
    expect(HEARTBEAT_TTL_S * 1000).toBeGreaterThanOrEqual(4 * HEARTBEAT_EVERY_MS);
  });
});
