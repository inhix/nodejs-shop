import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_WARNING_INTERVAL_MS, createRedisClient } from './redis.module.js';

describe('createRedisClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('warns about connection errors at most once a minute (#120)', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // Never connected: only the error listener is under test.
    const client = createRedisClient('redis://127.0.0.1:1');
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:1');

    client.emit('error', refused);
    client.emit('error', refused);
    vi.advanceTimersByTime(CONNECTION_WARNING_INTERVAL_MS - 1);
    client.emit('error', refused);
    expect(warn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    client.emit('error', refused);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
