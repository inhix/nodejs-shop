import type { Role } from '@shop/contracts';
import { and, inArray, isNull, sql } from 'drizzle-orm';

import type { Transaction } from '../database/drizzle.js';
import { hasPermission } from './permissions.js';
import { users } from './users.schema.js';

export interface LockedUser {
  readonly id: string;
  readonly role: Role;
  readonly email: string;
  readonly emailVerified: boolean;
}

/** The acting admin and the person, locked in ID order (no deadlocks); never a deleted account. */
export function lockBoth(actorId: string, userId: string, tx: Transaction): Promise<LockedUser[]> {
  return tx
    .select({
      id: users.id,
      role: users.role,
      email: users.email,
      emailVerified: sql<boolean>`${users.emailVerifiedAt} IS NOT NULL`,
    })
    .from(users)
    .where(and(inArray(users.id, [actorId, userId]), isNull(users.deletedAt)))
    .orderBy(users.id)
    .for('update');
}

/** The actor's role may have changed since the request was authorized (#95). */
export function mayManage(locked: readonly LockedUser[], actorId: string): boolean {
  const actor = locked.find((row) => row.id === actorId);
  return actor !== undefined && hasPermission(actor.role, 'users:manage');
}
