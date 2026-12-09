import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import type { Pool } from 'pg';

import type { AppConfig } from '../config/config.js';
import { DatabaseModule, PG_PROBE_POOL } from '../database/database.module.js';
import { pinoOptions } from '../logging/pino-options.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { JobRunner } from '../platform/queue/job-runner.js';
import { REDIS_CLIENT, RedisModule } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { SessionCleanupJob } from '../users/session-cleanup.job.js';
import { UsersJobsModule } from '../users/users-jobs.module.js';
import { WorkerHealthServer } from './health-server.js';

/** Every job handler the worker runs. Each module's jobs module exports its handlers. */
export const JOB_HANDLERS = Symbol('JOB_HANDLERS');

export interface WorkerModuleOptions {
  /** Where logs go instead of stdout; tests use it to read them. */
  readonly logDestination?: DestinationStream;
  /** Tests shorten how long an idle worker waits before polling again. */
  readonly drainDelaySeconds?: number;
}

/**
 * The worker process (ADR 0018): runs queued and scheduled jobs. No HTTP API, no session
 * guard, no rate limiter; it serves only its own health endpoints.
 */
@Module({})
export class WorkerModule {
  static forRoot(config: AppConfig, options: WorkerModuleOptions = {}): DynamicModule {
    const logger = pinoOptions(config);
    return {
      module: WorkerModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp:
            options.logDestination === undefined ? logger : [logger, options.logDestination],
        }),
        DatabaseModule.forRoot(config.DATABASE_URL),
        // For the readiness check only; jobs get their own connections (queue-redis.ts).
        RedisModule.forRoot(config.REDIS_URL),
        UsersJobsModule,
      ],
      providers: [
        // Listed explicitly (#155, decision 3): a new job is one more entry here.
        {
          provide: JOB_HANDLERS,
          inject: [SessionCleanupJob],
          useFactory: (...handlers: JobHandler[]): JobHandler[] => handlers,
        },
        {
          provide: JobRunner,
          inject: [JOB_HANDLERS],
          useFactory: (handlers: JobHandler[]) =>
            new JobRunner(handlers, {
              redisUrl: config.REDIS_URL,
              drainDelaySeconds: options.drainDelaySeconds,
            }),
        },
        {
          provide: WorkerHealthServer,
          inject: [PG_PROBE_POOL, REDIS_CLIENT, JobRunner],
          useFactory: (pool: Pool, redis: RedisClient, runner: JobRunner) =>
            new WorkerHealthServer(pool, redis, runner),
        },
      ],
    };
  }
}
