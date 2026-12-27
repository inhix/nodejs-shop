import { Controller, Get, HttpStatus, Inject } from '@nestjs/common';
import { livenessSchema, readinessSchema, systemStatusSchema } from '@shop/contracts';
import type {
  Liveness,
  Readiness,
  ReadinessChecks,
  SystemStatus,
  SystemStatusChecks,
} from '@shop/contracts';
import type { Pool } from 'pg';

import { PG_PROBE_POOL, PG_STATUS_POOL } from '../database/database.module.js';
import { createDatabase } from '../database/drizzle.js';
import { Public } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { EVENTS_STUCK_AFTER_MS, oldestWaitingEventMs } from '../platform/outbox/outbox-backlog.js';
import { hasHeartbeat } from '../platform/queue/worker-heartbeat.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { probe, readinessStatus, reuseFor } from './probe.js';

const CHECK_TIMEOUT_MS = 1_000;

/**
 * Readiness answers from a result at most this old. The load balancer probes every few
 * seconds; anyone else calling it in a loop costs one query a second, not a pool full (#98).
 */
export const READINESS_CACHE_MS = 1_000;

/** The status page is open to everyone, and an uptime service asks once a minute. */
export const STATUS_CACHE_MS = 5_000;

/** Called by the load balancer and probes, which carry no session. */
@Controller('health')
@Public()
export class HealthController {
  constructor(
    // Its own connection: a full request pool is busy, not down (#120, E1).
    @Inject(PG_PROBE_POOL) private readonly pool: Pool,
    @Inject(PG_STATUS_POOL) private readonly statusPool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
  ) {}

  private readonly checks = reuseFor(READINESS_CACHE_MS, async (): Promise<ReadinessChecks> => {
    const [postgres, redis] = await Promise.all([
      probe(() => this.pool.query('SELECT 1'), CHECK_TIMEOUT_MS),
      probe(() => this.redis.ping(), CHECK_TIMEOUT_MS),
    ]);
    return { postgres, redis };
  });

  private readonly statusChecks = reuseFor(
    STATUS_CACHE_MS,
    async (): Promise<SystemStatusChecks> => {
      const [ready, worker, events] = await Promise.all([
        this.checks(),
        probe(async () => {
          if (!(await hasHeartbeat(this.redis))) throw new Error('No worker is well');
        }, CHECK_TIMEOUT_MS),
        probe(async () => {
          const waitedMs = await oldestWaitingEventMs(createDatabase(this.statusPool));
          if (waitedMs !== undefined && waitedMs >= EVENTS_STUCK_AFTER_MS) {
            throw new Error('Events are stuck');
          }
        }, CHECK_TIMEOUT_MS),
      ]);
      return { ...ready, worker, events };
    },
  );

  /** Liveness: the process is up and serving HTTP. Deliberately has no dependencies. */
  @Get('live')
  @ResponseSchema(livenessSchema)
  live(): Liveness {
    return { status: 'ok' };
  }

  /** Readiness: whether this instance can serve traffic. Used by the load balancer. */
  @Get('ready')
  @ResponseSchema(readinessSchema)
  async ready(): Promise<Readiness> {
    const checks = await this.checks();
    const status = readinessStatus(checks);
    if (status === 'unavailable') {
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, { extensions: { checks } });
    }
    return { status, checks };
  }

  /**
   * For an outside service that tells the owner when something is wrong (docs/runbooks/status-page.md).
   * Not for a load balancer: a stopped worker is no reason to take the API away.
   */
  @Get('status')
  @ResponseSchema(systemStatusSchema)
  async status(): Promise<SystemStatus> {
    const checks = await this.statusChecks();
    if (Object.values(checks).includes('down')) {
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, { extensions: { checks } });
    }
    return { status: 'ok', checks };
  }
}
