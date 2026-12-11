import { sql } from 'drizzle-orm';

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
      sql`SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted`,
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
