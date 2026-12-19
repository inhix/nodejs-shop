import { sql } from 'drizzle-orm';

import type { Transaction } from '../../src/database/drizzle.js';

import type { MigratedDatabase } from './postgres.js';

/**
 * Waits until at least `count` lock requests are waiting in Postgres, so a race test knows the
 * request it started is now blocked behind the lock the test holds. Gives up after `timeoutMs`
 * without failing: code that takes no lock never waits, and the test's own assertions then
 * show what went wrong.
 */
export async function waitForLockWaiters(
  db: MigratedDatabase['db'],
  count = 1,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await db.execute<{ waiting: number }>(
      // Only this database's sessions: other test files share the server.
      sql`SELECT count(*)::int AS waiting
          FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted AND a.datname = current_database()`,
    );
    if ((result.rows[0]?.waiting ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A promise the test resolves when it chooses: holds a transaction or a fake provider open. */
export function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * Runs `action` while another transaction holds the rows `lock` locks (#183 TI6): for work that
 * must skip locked rows (`SKIP LOCKED`) rather than wait. Fails after `timeoutMs` if `action`
 * waits instead, and always releases the lock, so such a failure is reported, not a hang.
 */
export async function whileRowsLocked<T>(
  db: MigratedDatabase['db'],
  lock: (tx: Transaction) => Promise<unknown>,
  action: () => Promise<T>,
  timeoutMs = 5_000,
): Promise<T> {
  const release = gate();
  const locked = gate();
  const holder = db.transaction(async (tx) => {
    await lock(tx);
    locked.open();
    await release.opened;
  });
  await locked.opened;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      action(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Waited over ${String(timeoutMs)} ms for a locked row`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    release.open();
    await holder;
  }
}
