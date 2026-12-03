import { Inject, Logger, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

import { createDatabase } from './drizzle.js';

/** Injection token for the shared Postgres connection pool. */
export const PG_POOL = Symbol('PG_POOL');

/** Injection token for the Drizzle client (`Database`), built on `PG_POOL`. */
export const DRIZZLE = Symbol('DRIZZLE');

const logger = new Logger('Database');

export function createPool(connectionString: string): Pool {
  const pool = new Pool({
    connectionString,
    application_name: 'shop-api',
    max: 10,
    // Fail fast instead of queueing requests behind an unreachable database.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // No query runs longer, and nothing waits for a lock longer, than this: a stuck holder or
    // a runaway query fails its request (503, see isDatabaseBusy) instead of holding a
    // connection forever (#105). Requests normally finish in milliseconds.
    statement_timeout: 10_000,
    lock_timeout: 5_000,
    // A connection left inside an open transaction (a bug, a hung await) keeps its row locks;
    // statement_timeout does not apply while idle. End it instead (#113, D9).
    idle_in_transaction_session_timeout: 60_000,
  });
  // An idle connection dropped by the server (restart, failover) is emitted here.
  // Without a listener Node treats it as unhandled and the process crashes.
  pool.on('error', (error) => {
    logger.warn({ err: error }, 'Idle Postgres connection failed');
  });
  return pool;
}

/**
 * Provides `PG_POOL` and `DRIZZLE` app-wide. Connections open lazily, on the first query.
 * Drizzle uses the same pool, so the pool is the one thing to close on shutdown.
 */
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  static forRoot(databaseUrl: string): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        { provide: PG_POOL, useFactory: () => createPool(databaseUrl) },
        { provide: DRIZZLE, inject: [PG_POOL], useFactory: createDatabase },
      ],
      exports: [PG_POOL, DRIZZLE],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
