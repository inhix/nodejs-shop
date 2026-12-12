import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_CLEANUP_BATCH, SessionCleanupJob } from '../../src/users/session-cleanup.job.js';
import { PostgresSessionStore } from '../../src/users/session.store.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { whileRowsLocked } from '../support/locks.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const HOUR_MS = 60 * 60 * 1000;

describe('expired session cleanup (real Postgres)', () => {
  let database: MigratedDatabase;
  let store: PostgresSessionStore;
  let job: SessionCleanupJob;
  let customerId: string;
  let staffId: string;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    store = new PostgresSessionStore(database.db);
    job = new SessionCleanupJob(store);
    const inserted = await database.db
      .insert(users)
      .values([
        {
          email: 'customer@example.com',
          passwordHash: 'not a real hash',
          firstName: 'Customer',
          lastName: 'User',
          role: 'customer',
        },
        {
          email: 'staff@example.com',
          passwordHash: 'not a real hash',
          firstName: 'Staff',
          lastName: 'User',
          role: 'staff',
        },
      ])
      .returning({ id: users.id });
    customerId = inserted[0]?.id ?? '';
    staffId = inserted[1]?.id ?? '';
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.db.delete(sessions);
  });

  afterAll(async () => {
    await database.stop();
  });

  async function session(
    label: string,
    userId: string,
    expiresAt: Date,
    absoluteExpiresAt: Date | null = null,
  ): Promise<void> {
    await database.db
      .insert(sessions)
      .values({ tokenHash: label, userId, expiresAt, absoluteExpiresAt });
  }

  /** How many rows each `deleteExpired` call deleted, in order. */
  function recordBatches(): number[] {
    const batches: number[] = [];
    const deleteExpired = store.deleteExpired.bind(store);
    vi.spyOn(store, 'deleteExpired').mockImplementation(async (now, limit) => {
      const deleted = await deleteExpired(now, limit);
      batches.push(deleted);
      return deleted;
    });
    return batches;
  }

  async function remaining(): Promise<string[]> {
    const rows = await database.db.select({ label: sessions.tokenHash }).from(sessions);
    return rows.map((row) => row.label).sort();
  }

  it('deletes expired customer and staff sessions and keeps active ones', async () => {
    const now = Date.now();
    await session('customer-expired', customerId, new Date(now - HOUR_MS));
    await session('customer-active', customerId, new Date(now + HOUR_MS));
    // Staff: the absolute limit has passed, so (by the CHECK) has expires_at.
    await session('staff-expired', staffId, new Date(now - 2 * HOUR_MS), new Date(now - HOUR_MS));
    await session('staff-active', staffId, new Date(now + HOUR_MS), new Date(now + 2 * HOUR_MS));

    await job.handle();

    expect(await remaining()).toEqual(['customer-active', 'staff-active']);
  });

  it('treats a session expiring exactly now as expired, as authentication does', async () => {
    const now = new Date();
    await session('at-the-limit', customerId, now);
    await session('a-millisecond-later', customerId, new Date(now.getTime() + 1));

    expect(await store.deleteExpired(now, 10)).toBe(1);
    expect(await remaining()).toEqual(['a-millisecond-later']);
  });

  it('deletes in batches until nothing expired is left', async () => {
    const total = 2 * SESSION_CLEANUP_BATCH + 500;
    await database.db.execute(sql`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT 'bulk-' || n, ${customerId}, now() - interval '1 hour'
      FROM generate_series(1, ${total}) AS n`);
    await session('customer-active', customerId, new Date(Date.now() + HOUR_MS));
    const batches = recordBatches();

    await job.handle();

    expect(batches).toEqual([SESSION_CLEANUP_BATCH, SESSION_CLEANUP_BATCH, 500]);
    expect(await remaining()).toEqual(['customer-active']);
  });

  it('skips a session another run holds, instead of waiting for it (#183 TI6)', async () => {
    const past = new Date(Date.now() - HOUR_MS);
    await session('held', customerId, past);
    await session('free', customerId, past);

    const deleted = await whileRowsLocked(
      database.db,
      (tx) => tx.select().from(sessions).where(eq(sessions.tokenHash, 'held')).for('update'),
      () => store.deleteExpired(new Date(), 10),
    );

    expect(deleted).toBe(1);
    expect(await remaining()).toEqual(['held']);
  });

  it('does nothing on a second run', async () => {
    await session('expired', customerId, new Date(Date.now() - HOUR_MS));
    await job.handle();
    const batches = recordBatches();

    await job.handle();

    expect(batches).toEqual([0]);
  });
});
