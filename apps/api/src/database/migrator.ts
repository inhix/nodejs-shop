import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

import { DB_CASING } from './casing.js';

/** Where applied migrations are recorded (Drizzle's defaults, stated so they cannot drift). */
export const MIGRATIONS_SCHEMA = 'drizzle';
export const MIGRATIONS_TABLE = '__drizzle_migrations';

/**
 * Key of the session-level advisory lock held while migrating. Any fixed number works, as long
 * as nothing else in the app uses it.
 */
export const MIGRATION_LOCK_KEY = 4_721_906_335;

export interface MigrationOptions {
  readonly databaseUrl: string;
  readonly migrationsFolder: string;
  /** How long to wait for another runner to finish before giving up. */
  readonly lockWaitMs?: number;
  /**
   * How long one migration statement may wait for a table lock. A migration stuck behind a long
   * transaction would otherwise make every later query on that table queue behind it.
   */
  readonly statementLockTimeoutMs?: number;
}

export interface MigrationResult {
  readonly applied: number;
  readonly total: number;
}

/**
 * Applies pending migrations in one transaction, so a failure leaves the database unchanged.
 *
 * Drizzle's migrator takes no lock: two runners started together would both read the same
 * last migration and apply the rest twice. The advisory lock serializes them, on one dedicated
 * connection, so the lock and the migrations share a session.
 */
export async function runMigrations(options: MigrationOptions): Promise<MigrationResult> {
  const client = new Client({
    connectionString: options.databaseUrl,
    application_name: 'shop-migrate',
  });
  await client.connect();
  try {
    await setLockTimeout(client, options.lockWaitMs ?? 300_000);
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await setLockTimeout(client, options.statementLockTimeoutMs ?? 10_000);
      const before = await countApplied(client);
      await migrate(drizzle({ client, casing: DB_CASING }), {
        migrationsFolder: options.migrationsFolder,
        migrationsSchema: MIGRATIONS_SCHEMA,
        migrationsTable: MIGRATIONS_TABLE,
      });
      const total = await countApplied(client);
      return { applied: total - before, total };
    } finally {
      // Postgres also releases the lock when the connection closes, so a failed unlock (for
      // example after the connection dropped) must not hide the error that got us here.
      await client
        .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
        .catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}

async function setLockTimeout(client: Client, ms: number): Promise<void> {
  await client.query("SELECT set_config('lock_timeout', $1, false)", [`${String(ms)}ms`]);
}

async function countApplied(client: Client): Promise<number> {
  const table = `${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`;
  const exists = await client.query<{ exists: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [table],
  );
  if (exists.rows[0]?.exists !== true) return 0;
  const result = await client.query<{ count: string }>(`SELECT count(*) AS count FROM ${table}`);
  return Number(result.rows[0]?.count ?? 0);
}
