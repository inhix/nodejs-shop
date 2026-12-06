import { Controller, Get, HttpStatus, Inject } from '@nestjs/common';
import { livenessSchema, readinessSchema } from '@shop/contracts';
import type { Liveness, Readiness, ReadinessChecks } from '@shop/contracts';
import type { Pool } from 'pg';

import { PG_PROBE_POOL } from '../database/database.module.js';
import { Public } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { probe, readinessStatus } from './probe.js';

const CHECK_TIMEOUT_MS = 1_000;

/**
 * Readiness answers from a result at most this old. The load balancer probes every few
 * seconds; anyone else calling it in a loop costs one query a second, not a pool full (#98).
 */
export const READINESS_CACHE_MS = 1_000;

/** Called by the load balancer and probes, which carry no session. */
@Controller('health')
@Public()
export class HealthController {
  private recent: { readonly until: number; readonly checks: Promise<ReadinessChecks> } | undefined;

  constructor(
    // Its own connection: a full request pool is busy, not down (#120, E1).
    @Inject(PG_PROBE_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
  ) {}

  private checks(): Promise<ReadinessChecks> {
    const now = Date.now();
    if (this.recent !== undefined && this.recent.until > now) return this.recent.checks;
    const checks = Promise.all([
      probe(() => this.pool.query('SELECT 1'), CHECK_TIMEOUT_MS),
      probe(() => this.redis.ping(), CHECK_TIMEOUT_MS),
    ]).then(([postgres, redis]) => ({ postgres, redis }));
    this.recent = { until: now + READINESS_CACHE_MS, checks };
    return checks;
  }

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
}
