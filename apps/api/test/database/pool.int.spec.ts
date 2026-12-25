import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPool } from '../../src/database/database.module.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('the connection pool (real Postgres)', () => {
  let database: MigratedDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  // Without a listener Node ends the process for an `error` event, here the test run (#470 S10).
  it.each(['in use', 'idle'] as const)('survives losing a connection that is %s', async (state) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const pool = createPool(database.url, { max: 1 });
    try {
      const client = await pool.connect();
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      if (state === 'idle') client.release();

      await database.pool.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalled();
      });

      if (state === 'in use') client.release();
      // The dead connection left the pool: the next query gets a new one.
      expect((await pool.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    } finally {
      warn.mockRestore();
      await pool.end();
    }
  });
});
