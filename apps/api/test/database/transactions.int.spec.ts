import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createPool } from '../../src/database/database.module.js';
import { createDatabase } from '../../src/database/drizzle.js';
import type { Database } from '../../src/database/drizzle.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

// One connection, so a transaction that keeps it leaves nothing for the next.
describe('transactions give their connection back (#567)', () => {
  let database: MigratedDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  beforeEach(() => {
    // The owner's: one test creates a table, to see it undone.
    pool = createPool(database.ownerUrl, { max: 1 });
    db = createDatabase(pool);
  });

  afterEach(async () => {
    await pool.end();
  });

  afterAll(async () => {
    await database.stop();
  });

  const one = async () => (await db.execute<{ one: number }>(sql`SELECT 1 AS one`)).rows;

  it('when it cannot even begin, and that connection is not used again', async () => {
    pool.once('acquire', (client: PoolClient) => {
      Object.assign(client, {
        query: () => Promise.reject(new Error('Connection terminated unexpectedly')),
      });
    });

    await expect(db.transaction((tx) => tx.execute(sql`SELECT 1`))).rejects.toThrow();

    expect(pool.totalCount).toBe(0);
    expect(await db.transaction(() => Promise.resolve('works'))).toBe('works');
  });

  it('when it rolls back, undoing its work and keeping the connection', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`CREATE TABLE undone (id int)`);
        throw new Error('the work failed');
      }),
    ).rejects.toThrow('the work failed');

    expect(pool.idleCount).toBe(1);
    expect((await db.execute(sql`SELECT to_regclass('undone') AS found`)).rows).toEqual([
      { found: null },
    ]);
    expect(await one()).toEqual([{ one: 1 }]);
  });

  it('when it commits, with the isolation level it asked for', async () => {
    const level = await db.transaction((tx) => tx.execute(sql`SHOW transaction_isolation`), {
      isolationLevel: 'serializable',
    });

    expect(level.rows).toEqual([{ transaction_isolation: 'serializable' }]);
    expect(pool.idleCount).toBe(1);
  });
});
