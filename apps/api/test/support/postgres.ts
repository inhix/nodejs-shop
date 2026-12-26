import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { inject } from 'vitest';

import { setUpAppUser } from '../../src/database/app-user.js';
import { DB_CASING } from '../../src/database/casing.js';
import { createDatabase } from '../../src/database/drizzle.js';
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

/** The API's own user, as in production: a query it has no right to fails its test. */
const APP_USER = { name: 'shop_app', password: 'integration-tests-only' };

export interface MigratedDatabase {
  /** Connected as the owner of the tables, to prepare and check data. */
  readonly db: NodePgDatabase<typeof schema>;
  readonly pool: Pool;
  /** For the app under test: `shop_app`, which can only read and change rows. */
  readonly url: string;
  /** For what only the owner may do, such as migrations. */
  readonly ownerUrl: string;
  stop(): Promise<void>;
}

/**
 * A fresh, fully migrated database of its own, cloned from the template that the integration
 * project's globalSetup migrated once (support/global-setup.ts), on the Postgres shared by the
 * whole run. Use it unless a test needs a server of its own (see `startMigratedDatabase`).
 */
export async function createTestDatabase(): Promise<MigratedDatabase> {
  const shared = inject('sharedPostgres');
  // Only the integration project's globalSetup provides it (vitest.config.ts).
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- undefined outside it
  if (shared === undefined) throw new Error('No shared Postgres: name the file *.int.spec.ts');
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  await adminQuery(shared.adminUrl, `CREATE DATABASE ${name} TEMPLATE ${shared.template}`);
  const url = new URL(shared.adminUrl);
  url.pathname = `/${name}`;
  const connection = connect(withLockTimeout(url.toString()));
  return {
    ...connection,
    async stop() {
      await connection.pool.end();
      // FORCE closes whatever a test left open, as stopping its container used to.
      await adminQuery(shared.adminUrl, `DROP DATABASE ${name} WITH (FORCE)`);
    },
  };
}

/**
 * Postgres from docker-compose.yml's image in a container of its own, with every committed
 * migration applied. Slower than `createTestDatabase`: only for tests that must not share the
 * server, such as ones that need a server-wide view of it or restart it.
 */
export async function startMigratedDatabase(): Promise<
  MigratedDatabase & { readonly container: StartedPostgreSqlContainer }
> {
  const container = await new PostgreSqlContainer(composeImage('postgres')).start();
  const url = withLockTimeout(container.getConnectionUri());
  await runMigrations({ databaseUrl: url, migrationsFolder: MIGRATIONS });
  await createAppUser(url);
  const connection = connect(url);
  return {
    ...connection,
    container,
    async stop() {
      await connection.pool.end();
      await container.stop();
    },
  };
}

/**
 * A query waiting on a lock for more than 10 s fails, so a locking mistake fails its test
 * quickly instead of hanging the run (#95). Deliberate waits in tests last well under that.
 */
function withLockTimeout(url: string): string {
  return `${url}?options=${encodeURIComponent('-c lock_timeout=10000')}`;
}

/** Makes `shop_app` with the real setup command's code. `url` is the owner's. */
export async function createAppUser(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url });
  try {
    await setUpAppUser(createDatabase(pool), APP_USER);
  } finally {
    await pool.end();
  }
}

function connect(ownerUrl: string): Omit<MigratedDatabase, 'stop'> {
  const pool = new Pool({ connectionString: ownerUrl });
  // An idle connection the server drops (e.g. FATAL 57P01 while a database is dropped) is
  // reported here. Without a listener it becomes an unhandled error that fails the run. A
  // failing query still rejects its own promise, so nothing a test checks is hidden.
  pool.on('error', () => undefined);
  const url = new URL(ownerUrl);
  url.username = APP_USER.name;
  url.password = APP_USER.password;
  const db = drizzle({ client: pool, schema, casing: DB_CASING });
  return { db, pool, url: url.toString(), ownerUrl };
}

async function adminQuery(url: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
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
      // Only this database's sessions: other test files share the server.
      `SELECT count(DISTINCT l.pid)::int AS waiting
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE NOT l.granted AND a.datname = current_database()`,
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
