import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { z } from 'zod';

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
 * connection, so the lock and the migrations share a session. Under the lock, it first checks
 * the database's migration history against the folder (`assertHistoryMatches`).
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
      await assertHistoryMatches(client, options.migrationsFolder);
      await migrate(drizzle({ client, casing: DB_CASING }), {
        migrationsFolder: options.migrationsFolder,
        migrationsSchema: MIGRATIONS_SCHEMA,
        migrationsTable: MIGRATIONS_TABLE,
      });
      // Committed: whatever fails from here on must not be reported as "nothing applied".
      try {
        const total = await countApplied(client);
        return { applied: total - before, total };
      } catch (error) {
        throw new MigrationsAppliedError(error);
      }
    } finally {
      // Postgres also releases the lock when the connection closes, so a failed unlock (for
      // example after the connection dropped) must not hide the error that got us here.
      await client
        .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
        .catch(() => undefined);
    }
  } finally {
    // Closing can fail on a dropped connection; that must not turn a success into a failure,
    // or hide the error that got us here.
    await client.end().catch(() => undefined);
  }
}

/** The migrations committed, then a later step failed (#120). */
export class MigrationsAppliedError extends Error {
  constructor(cause: unknown) {
    super('The migrations were applied, but a later step failed', { cause });
    this.name = 'MigrationsAppliedError';
  }
}

/** The migrations folder and the database's record of applied migrations disagree. */
export class MigrationHistoryError extends Error {
  constructor(message: string) {
    super(`${message}. Nothing was applied.`);
    this.name = 'MigrationHistoryError';
  }
}

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number().int(), when: z.number().int(), tag: z.string() })),
});

interface MigrationFile {
  readonly tag: string;
  /** The journal's `when`, which Drizzle stores as `created_at` once applied. */
  readonly when: number;
  /** SHA-256 of the file, computed as Drizzle does. */
  readonly hash: string;
}

/** The committed migrations in journal order, read the way Drizzle reads them. */
export function readMigrations(migrationsFolder: string): MigrationFile[] {
  const journal = journalSchema.parse(
    JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')),
  );
  return journal.entries.map(({ tag, when }) => ({
    tag,
    when,
    hash: createHash('sha256')
      .update(readFileSync(join(migrationsFolder, `${tag}.sql`), 'utf8'))
      .digest('hex'),
  }));
}

/**
 * Refuses to migrate when Drizzle would silently do the wrong thing (#113, D2). Drizzle applies
 * only migrations dated after the newest applied one, and never compares hashes, so without
 * this it would skip a migration merged in the wrong date order and miss an edited one, then
 * report the database up to date.
 */
async function assertHistoryMatches(client: Client, migrationsFolder: string): Promise<void> {
  const files = readMigrations(migrationsFolder);
  for (const [index, file] of files.entries()) {
    const previous = files[index - 1];
    if (previous !== undefined && file.when <= previous.when) {
      throw new MigrationHistoryError(
        `Migration ${file.tag} is not dated after ${previous.tag} in meta/_journal.json`,
      );
    }
  }

  const applied = await appliedMigrations(client);
  const byDate = new Map(files.map((file) => [file.when, file]));
  for (const row of applied) {
    const file = byDate.get(row.when);
    if (file === undefined) {
      throw new MigrationHistoryError(
        `An applied migration (dated ${String(row.when)}) is missing from the migrations folder`,
      );
    }
    if (file.hash !== row.hash) {
      throw new MigrationHistoryError(
        `Migration ${file.tag} was changed after it was applied; add a new migration instead`,
      );
    }
  }

  const newest = Math.max(...applied.map((row) => row.when));
  const appliedDates = new Set(applied.map((row) => row.when));
  const skipped = files.find((file) => !appliedDates.has(file.when) && file.when < newest);
  if (skipped !== undefined) {
    throw new MigrationHistoryError(
      `Migration ${skipped.tag} is dated before the newest applied migration, so it would be ` +
        'skipped; give it a later date in meta/_journal.json',
    );
  }
}

async function appliedMigrations(
  client: Client,
): Promise<{ readonly hash: string; readonly when: number }[]> {
  if (!(await migrationsTableExists(client))) return [];
  const result = await client.query<{ hash: string; created_at: string }>(
    `SELECT hash, created_at FROM ${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`,
  );
  return result.rows.map((row) => ({ hash: row.hash, when: Number(row.created_at) }));
}

async function setLockTimeout(client: Client, ms: number): Promise<void> {
  await client.query("SELECT set_config('lock_timeout', $1, false)", [`${String(ms)}ms`]);
}

async function migrationsTableExists(client: Client): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [`${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`],
  );
  return result.rows[0]?.exists === true;
}

async function countApplied(client: Client): Promise<number> {
  if (!(await migrationsTableExists(client))) return 0;
  const result = await client.query<{ count: string }>(
    `SELECT count(*) AS count FROM ${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`,
  );
  return Number(result.rows[0]?.count ?? 0);
}
