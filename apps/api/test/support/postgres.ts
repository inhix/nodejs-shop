import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { DB_CASING } from '../../src/database/casing.js';
import { runMigrations } from '../../src/database/migrator.js';
import * as schema from '../../src/database/schema.js';
import { composeImage } from './images.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

export const CHECK_VIOLATION = '23514';
export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';
/** `ON DELETE RESTRICT` reports its own SQLSTATE, not the generic foreign key one. */
export const RESTRICT_VIOLATION = '23001';
/** `FOR UPDATE NOWAIT` on a row another transaction holds. */
export const LOCK_NOT_AVAILABLE = '55P03';

export interface MigratedDatabase {
  readonly db: NodePgDatabase<typeof schema>;
  readonly pool: Pool;
  readonly url: string;
  stop(): Promise<void>;
}

/** Postgres from docker-compose.yml's image, with every committed migration applied. */
export async function startMigratedDatabase(): Promise<MigratedDatabase> {
  const container = await new PostgreSqlContainer(composeImage('postgres')).start();
  // A query waiting on a lock for more than 10 s fails, so a locking mistake fails its test
  // quickly instead of hanging the run (#95). Deliberate waits in tests last well under that.
  const url = `${container.getConnectionUri()}?options=${encodeURIComponent('-c lock_timeout=10000')}`;
  await runMigrations({ databaseUrl: url, migrationsFolder: MIGRATIONS });
  const pool = new Pool({ connectionString: url });
  // An idle connection the server drops (e.g. FATAL 57P01 while the container shuts down) is
  // reported here. Without a listener it becomes an unhandled error that fails the run. A
  // failing query still rejects its own promise, so nothing a test checks is hidden.
  pool.on('error', () => undefined);
  return {
    db: drizzle({ client: pool, schema, casing: DB_CASING }),
    pool,
    url,
    async stop() {
      await pool.end();
      await container.stop();
    },
  };
}

export interface PgError {
  readonly code: string;
  readonly constraint: string;
}

/** The SQLSTATE and constraint of a Postgres error, or undefined for any other error. */
export function pgError(error: unknown): PgError | undefined {
  // Drizzle wraps the driver's error; plain `pg` queries throw it directly.
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (cause !== null && typeof cause === 'object' && 'code' in cause && 'constraint' in cause) {
    return { code: String(cause.code), constraint: String(cause.constraint) };
  }
  return undefined;
}

/**
 * Makes inserts into `table` fail for rows whose `column` is `value`, so a test can break the
 * last step of a transaction and check that nothing before it was kept. Returns the undo.
 */
export async function failInsertsInto(
  pool: Pool,
  table: 'sessions' | 'audit_log',
  column: 'user_id' | 'entity_id',
  value: string,
): Promise<() => Promise<void>> {
  if (!/^[0-9a-f-]{36}$/.test(value)) throw new Error('Expected a UUID');
  const name = `test_fail_${table}_${value.replaceAll('-', '')}`;
  await pool.query(
    `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'insert into ${table} failed on purpose (test)'; END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW
     WHEN (NEW.${column} = '${value}') EXECUTE FUNCTION ${name}()`,
  );
  return async () => {
    await pool.query(`DROP TRIGGER ${name} ON ${table}`);
    await pool.query(`DROP FUNCTION ${name}()`);
  };
}

/** Resolves once at least `queries` queries are waiting for a lock; fails after 5 s. */
export async function waitForLockWait(pool: Pool, queries = 1): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const { rows } = await pool.query<{ waiting: number }>(
      'SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks WHERE NOT granted',
    );
    if ((rows[0]?.waiting ?? 0) >= queries) return;
    if (Date.now() > deadline) throw new Error('No query waited for a lock');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The Postgres error behind a rejected query: its SQLSTATE and constraint name. */
export async function rejection(query: PromiseLike<unknown>): Promise<PgError> {
  try {
    await query;
  } catch (error) {
    const pg = pgError(error);
    if (pg !== undefined) return pg;
    throw error;
  }
  throw new Error('Expected Postgres to reject the query');
}
