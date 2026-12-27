import { Inject, Logger, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

import { createDatabase } from './drizzle.js';

/** Injection token for the shared Postgres connection pool. */
export const PG_POOL = Symbol('PG_POOL');

/** Injection token for the Drizzle client (`Database`), built on `PG_POOL`. */
export const DRIZZLE = Symbol('DRIZZLE');

/**
 * Injection token for the readiness probe's own connection. Through `PG_POOL` the probe would
 * wait for a free connection when requests hold them all, time out, and report a busy but
 * healthy instance as down, so the load balancer would pull it (#120, E1).
 */
export const PG_PROBE_POOL = Symbol('PG_PROBE_POOL');

/**
 * Injection token for the status page's own connection. Its query reads a table, which can be
 * locked or slow; on the readiness probe's connection it would hold up `SELECT 1` and make a
 * healthy instance look down (#686 C6).
 */
export const PG_STATUS_POOL = Symbol('PG_STATUS_POOL');

/** Above the status check's own limit of 1 s, so a slow query is gone before the next check. */
const STATUS_QUERY_TIMEOUT_MS = 2_000;

const logger = new Logger('Database');

export interface PoolOptions {
  readonly max?: number;
  /** Shown in `pg_stat_activity`. */
  readonly applicationName?: string;
  readonly statementTimeoutMs?: number;
}

export function createPool(connectionString: string, options: PoolOptions = {}): Pool {
  const pool = new Pool({
    connectionString,
    application_name: options.applicationName ?? 'shop-api',
    max: options.max ?? 10,
    // Fail fast instead of queueing requests behind an unreachable database.
    connectionTimeoutMillis: 5_000,
    // A connection that went silent (a failover, a dropped network path) fails its query here
    // instead of hanging until the kernel gives up, 15 minutes or more (#183 I5). Above
    // statement_timeout, so the server's own limit normally ends a slow query first.
    query_timeout: 15_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    idleTimeoutMillis: 30_000,
    // No query runs longer, and nothing waits for a lock longer, than this: a stuck holder or
    // a runaway query fails its request (503, see isDatabaseBusy) instead of holding a
    // connection forever (#105). Requests normally finish in milliseconds.
    statement_timeout: options.statementTimeoutMs ?? 10_000,
    lock_timeout: 5_000,
    // No JIT: Postgres would compile a catalog query again on every request, which took up to ten
    // times longer than running it (#425 N4). It pays off for reports of seconds, not for these.
    options: '-c jit=off',
    // A connection left inside an open transaction (a bug, a hung await) keeps its row locks;
    // statement_timeout does not apply while idle. End it instead (#113, D9).
    idle_in_transaction_session_timeout: 60_000,
  });
  // A connection dropped by the server (restart, failover) emits `error`, and without a listener
  // Node ends the process. The pool listens only while it is idle, so each connection gets its own
  // listener: one in use, or inside a transaction, must not stop the worker either (#470 S10).
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      logger.warn({ err: error }, 'Postgres connection failed');
    });
  });
  // The pool repeats an idle connection's error, already logged above.
  pool.on('error', () => undefined);
  return pool;
}

/**
 * Provides `PG_POOL`, `DRIZZLE`, `PG_PROBE_POOL` and `PG_STATUS_POOL` app-wide. Connections open
 * lazily, on the first query. Drizzle uses `PG_POOL`, so the pools are what to close on shutdown.
 */
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(PG_PROBE_POOL) private readonly probePool: Pool,
    @Inject(PG_STATUS_POOL) private readonly statusPool: Pool,
  ) {}

  static forRoot(databaseUrl: string): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        { provide: PG_POOL, useFactory: () => createPool(databaseUrl) },
        { provide: DRIZZLE, inject: [PG_POOL], useFactory: createDatabase },
        {
          provide: PG_PROBE_POOL,
          useFactory: () => createPool(databaseUrl, { max: 1, applicationName: 'shop-api-probe' }),
        },
        {
          provide: PG_STATUS_POOL,
          useFactory: () =>
            createPool(databaseUrl, {
              max: 1,
              applicationName: 'shop-api-status',
              statementTimeoutMs: STATUS_QUERY_TIMEOUT_MS,
            }),
        },
      ],
      exports: [PG_POOL, DRIZZLE, PG_PROBE_POOL, PG_STATUS_POOL],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.pool.end(), this.probePool.end(), this.statusPool.end()]);
  }
}
