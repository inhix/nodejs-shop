import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DB_CASING } from '../../src/database/casing.js';
import {
  MIGRATION_LOCK_KEY,
  MigrationHistoryError,
  runMigrations,
} from '../../src/database/migrator.js';
import { composeImage } from '../support/images.js';
import { waitForLockWait } from '../support/postgres.js';
import { createSql, widgets } from '../support/schema.js';

const REAL_MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

interface TestMigration {
  readonly sql: string;
  /** The journal date; by default each migration is a millisecond after the previous. */
  readonly when?: number;
  readonly tag?: string;
}

const FIRST_DATE = 1_700_000_000_000;

/** Writes a migrations folder in drizzle-kit's format, for testing the runner itself. */
function migrationsFolder(migrations: readonly (string | TestMigration)[]): string {
  const folder = mkdtempSync(join(tmpdir(), 'shop-migrations-'));
  mkdirSync(join(folder, 'meta'));
  const entries = migrations.map((migration, idx) => {
    const { sql, when, tag } = typeof migration === 'string' ? { sql: migration } : migration;
    const name = tag ?? `${String(idx).padStart(4, '0')}_test`;
    writeFileSync(join(folder, `${name}.sql`), sql);
    return { idx, version: '7', when: when ?? FIRST_DATE + idx, tag: name, breakpoints: true };
  });
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
  );
  return folder;
}

const LOCK_NOT_AVAILABLE = '55P03';
const CHECK_VIOLATION = '23514';

describe('runMigrations (real Postgres)', () => {
  // Unset when the container failed to start: the cause is then reported, not a crash here.
  let container: StartedPostgreSqlContainer | undefined;
  let databaseCount = 0;

  /** A fresh, empty database in the shared container, so tests cannot affect each other. */
  async function freshDatabase(): Promise<string> {
    if (container === undefined) throw new Error('The Postgres container did not start');
    databaseCount += 1;
    const name = `test_${String(databaseCount)}`;
    const admin = new Client({ connectionString: container.getConnectionUri() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${name}`;
    return url.toString();
  }

  async function withClient<T>(url: string, use: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return await use(client);
    } finally {
      await client.end();
    }
  }

  async function tableExists(url: string, table: string): Promise<boolean> {
    return withClient(url, async (client) => {
      const result = await client.query<{ exists: boolean }>(
        'SELECT to_regclass($1) IS NOT NULL AS exists',
        [table],
      );
      return result.rows[0]?.exists === true;
    });
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();
  });

  afterAll(async () => {
    await container?.stop();
  });

  it('applies the committed migrations once; a second run changes nothing', async () => {
    const url = await freshDatabase();
    const first = await runMigrations({ databaseUrl: url, migrationsFolder: REAL_MIGRATIONS });
    expect(first.applied).toBe(first.total);
    expect(first.total).toBeGreaterThan(0);
    expect(await runMigrations({ databaseUrl: url, migrationsFolder: REAL_MIGRATIONS })).toEqual({
      applied: 0,
      total: first.total,
    });
  });

  it('applies the column conventions in Postgres', async () => {
    const url = await freshDatabase();
    const folder = migrationsFolder([(await createSql({ widgets })).join('\n')]);
    await runMigrations({ databaseUrl: url, migrationsFolder: folder });

    await withClient(url, async (client) => {
      const db = drizzle({ client, casing: DB_CASING });
      const [created] = await db
        .insert(widgets)
        .values({ name: 'a', priceAmount: 100 })
        .returning();
      if (created === undefined) throw new Error('Insert returned no row');
      // UUIDv7: the version is the first digit of the third group.
      expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
      expect(created.currency).toBe('UAH');
      expect(created.deletedAt).toBeNull();

      const [updated] = await db
        .update(widgets)
        .set({ name: 'b' })
        .where(eq(widgets.id, created.id))
        .returning();
      expect(updated?.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
      expect(updated?.createdAt).toEqual(created.createdAt);

      await expect(db.insert(widgets).values({ name: 'c', priceAmount: -1 })).rejects.toMatchObject(
        { cause: { code: CHECK_VIOLATION } },
      );
    });
  });

  it('lets only one of two concurrent runners apply each migration', async () => {
    const url = await freshDatabase();
    await withClient(url, (client) => client.query('CREATE TABLE gate (id int)'));
    // The migration reads `gate`, which the holder below keeps locked, so the first runner
    // stays inside its migration until both runners are known to be waiting (#113, D13).
    const folder = migrationsFolder(['SELECT count(*) FROM gate;\nCREATE TABLE once (id int);']);
    const watcher = new Pool({ connectionString: url, max: 1 });
    try {
      await withClient(url, async (holder) => {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE gate IN ACCESS EXCLUSIVE MODE');
        const runs = Promise.all([
          runMigrations({ databaseUrl: url, migrationsFolder: folder }),
          runMigrations({ databaseUrl: url, migrationsFolder: folder }),
        ]);
        // One runner waits for `gate`, the other for the advisory lock.
        await waitForLockWait(watcher, 2);
        await holder.query('ROLLBACK');
        const results = await runs;
        expect(results.map((result) => result.applied).sort()).toEqual([0, 1]);
      });
    } finally {
      await watcher.end();
    }
    expect(await tableExists(url, 'once')).toBe(true);
  });

  describe('refuses, applying nothing, when Drizzle would silently do the wrong thing (#113, D2)', () => {
    async function refusal(url: string, folder: string): Promise<string> {
      try {
        await runMigrations({ databaseUrl: url, migrationsFolder: folder });
      } catch (error) {
        expect(error).toBeInstanceOf(MigrationHistoryError);
        return (error as Error).message;
      }
      throw new Error('Expected the migration to be refused');
    }

    it('a journal whose dates do not increase', async () => {
      const url = await freshDatabase();
      const folder = migrationsFolder([
        { sql: 'CREATE TABLE first (id int);', when: FIRST_DATE + 2 },
        { sql: 'CREATE TABLE second (id int);', when: FIRST_DATE + 1 },
      ]);
      expect(await refusal(url, folder)).toContain('0001_test is not dated after 0000_test');
      expect(await tableExists(url, 'first')).toBe(false);
    });

    it('a migration dated before the newest applied one, which Drizzle would skip', async () => {
      const url = await freshDatabase();
      const deployed = { sql: 'CREATE TABLE deployed (id int);', when: FIRST_DATE + 10, tag: 'b' };
      await runMigrations({ databaseUrl: url, migrationsFolder: migrationsFolder([deployed]) });
      // Merged later, but generated earlier on another branch.
      const older = { sql: 'CREATE TABLE older (id int);', when: FIRST_DATE + 5, tag: 'a' };
      const later = { sql: 'CREATE TABLE later (id int);', when: FIRST_DATE + 20, tag: 'c' };
      expect(await refusal(url, migrationsFolder([older, deployed, later]))).toContain(
        'Migration a is dated before the newest applied migration',
      );
      expect(await tableExists(url, 'later')).toBe(false);
    });

    it('a migration changed after it was applied', async () => {
      const url = await freshDatabase();
      await runMigrations({
        databaseUrl: url,
        migrationsFolder: migrationsFolder(['CREATE TABLE first (id int);']),
      });
      const edited = migrationsFolder([
        'CREATE TABLE first (id int, extra int);',
        'CREATE TABLE second (id int);',
      ]);
      expect(await refusal(url, edited)).toContain('0000_test was changed after it was applied');
      expect(await tableExists(url, 'second')).toBe(false);
    });

    it('an applied migration missing from the folder', async () => {
      const url = await freshDatabase();
      await runMigrations({
        databaseUrl: url,
        migrationsFolder: migrationsFolder([
          'CREATE TABLE first (id int);',
          'CREATE TABLE second (id int);',
        ]),
      });
      expect(await refusal(url, migrationsFolder(['CREATE TABLE first (id int);']))).toContain(
        `dated ${String(FIRST_DATE + 1)}) is missing`,
      );
    });
  });

  it('rolls back every pending migration when one fails', async () => {
    const url = await freshDatabase();
    const folder = migrationsFolder(['CREATE TABLE first (id int);', 'SELECT 1 / 0;']);
    // Drizzle wraps the Postgres error; the original is the cause.
    await expect(
      runMigrations({ databaseUrl: url, migrationsFolder: folder }),
    ).rejects.toMatchObject({ cause: { message: 'division by zero' } });
    expect(await tableExists(url, 'first')).toBe(false);
    // The migrations table itself is created before the transaction, so it exists but is empty.
    expect(
      await runMigrations({ databaseUrl: url, migrationsFolder: migrationsFolder([]) }),
    ).toEqual({ applied: 0, total: 0 });
  });

  it('gives up when another runner holds the lock too long', async () => {
    const url = await freshDatabase();
    await withClient(url, async (holder) => {
      await holder.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      await expect(
        runMigrations({ databaseUrl: url, migrationsFolder: REAL_MIGRATIONS, lockWaitMs: 200 }),
      ).rejects.toMatchObject({ code: LOCK_NOT_AVAILABLE });
    });
  });

  it('fails a migration that waits too long for a table lock instead of queueing traffic', async () => {
    const url = await freshDatabase();
    await withClient(url, (client) => client.query('CREATE TABLE busy (id int)'));
    await withClient(url, async (holder) => {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE busy IN ACCESS SHARE MODE');
      const folder = migrationsFolder(['ALTER TABLE busy ADD COLUMN extra int;']);
      await expect(
        runMigrations({ databaseUrl: url, migrationsFolder: folder, statementLockTimeoutMs: 200 }),
      ).rejects.toMatchObject({ cause: { code: LOCK_NOT_AVAILABLE } });
      await holder.query('ROLLBACK');
    });
  });
});
