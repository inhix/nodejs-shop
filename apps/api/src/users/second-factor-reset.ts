import { eq } from 'drizzle-orm';

import type { Transaction } from '../database/drizzle.js';
import type { ChangedBy, SecondFactorChanges } from './second-factor-changes.js';
import type { SessionStore } from './session.store.js';
import { secondFactors } from './users.schema.js';

export interface SecondFactorReset {
  readonly tx: Transaction;
  readonly sessions: SessionStore;
  readonly changes: SecondFactorChanges;
  readonly by: ChangedBy;
}

/**
 * Removes a user's second factor, signs them out everywhere and records it (ADR 0037). `false`
 * when there was none. The caller has locked the user `FOR UPDATE`, so a set-up or a code being
 * checked right now has finished, and its new session is ended here too.
 */
export async function removeSecondFactor(
  userId: string,
  { tx, sessions, changes, by }: SecondFactorReset,
): Promise<boolean> {
  const removed = await tx
    .delete(secondFactors)
    .where(eq(secondFactors.userId, userId))
    .returning({ id: secondFactors.id });
  if (removed.length === 0) return false;
  await sessions.revokeAllForUser(userId, tx);
  await changes.record('reset', userId, by, tx);
  return true;
}
