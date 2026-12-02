import type { Role } from '@shop/contracts';

export type RoleChangeRefusal = 'own_role' | 'forbidden' | 'not_found' | 'last_admin';

export interface RoleChangeFacts {
  readonly actorId: string;
  /** Whether the actor still holds `users:manage`, read inside the locking transaction. */
  readonly actorCanManage: boolean;
  readonly target: { readonly id: string; readonly role: Role } | undefined;
  readonly newRole: Role;
  /** Admins right now, counted under the same lock. */
  readonly adminCount: number;
}

/**
 * Why a role change must be refused, or `undefined` to allow it (ADR 0013, #66). Pure, so each
 * rule is tested on its own. `last_admin` cannot happen while only admins hold `users:manage`
 * (another admin always remains); it guards the day staff are given that permission.
 */
export function roleChangeRefusal(facts: RoleChangeFacts): RoleChangeRefusal | undefined {
  if (facts.target?.id === facts.actorId) return 'own_role';
  if (!facts.actorCanManage) return 'forbidden';
  if (facts.target === undefined) return 'not_found';
  if (facts.target.role === 'admin' && facts.newRole !== 'admin' && facts.adminCount <= 1) {
    return 'last_admin';
  }
  return undefined;
}
