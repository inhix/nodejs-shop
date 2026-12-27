import { Logger } from '@nestjs/common';
import type { BeforeApplicationShutdown } from '@nestjs/common';

import { leaveHeartbeat } from '../platform/queue/worker-heartbeat.js';
import type { RedisClient } from '../redis/redis.module.js';
import type { WorkerHealthServer } from './health-server.js';

export const HEARTBEAT_EVERY_MS = 30_000;

/**
 * Leaves a sign of life in Redis while the worker is ready, so the API's status page can tell when
 * it is not (#671). A process that runs but does no work leaves none.
 */
export class WorkerHeartbeat implements BeforeApplicationShutdown {
  private readonly logger = new Logger(WorkerHeartbeat.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly health: Pick<WorkerHealthServer, 'readiness'>,
    private readonly redis: RedisClient,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_EVERY_MS);
    this.timer.unref();
  }

  async beat(): Promise<void> {
    try {
      const { status, checks } = await this.health.readiness();
      if (status === 'ok') await leaveHeartbeat(this.redis);
      else this.logger.warn({ checks }, 'The worker is not ready, so it leaves no sign of life');
    } catch (error) {
      this.logger.warn({ err: error }, 'The worker could not leave its sign of life');
    }
  }

  beforeApplicationShutdown(): void {
    clearInterval(this.timer);
  }
}
