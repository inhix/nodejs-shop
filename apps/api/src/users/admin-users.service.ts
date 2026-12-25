import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminUser, AdminUserList, AdminUserListQuery, Role, User } from '@shop/contracts';
import { and, desc, eq, ilike, inArray, lt, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { SerialQueue } from '../database/serial-queue.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { hasPermission } from './permissions.js';
import { roleChangeRefusal } from './role-change-policy.js';
import type { RoleChangeRefusal } from './role-change-policy.js';
import { SecondFactorChanges } from './second-factor-changes.js';
import { removeSecondFactor } from './second-factor-reset.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';
import { fullName, secondFactors, users } from './users.schema.js';

const ADMIN_USER_COLUMNS = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  role: users.role,
  locale: users.locale,
  emailVerified: sql<boolean>`${users.emailVerifiedAt} IS NOT NULL`,
  // The inner `sql` keeps the table names: Drizzle drops them from a select's own fields.
  secondFactor: sql<boolean>`EXISTS (${sql`SELECT 1 FROM ${secondFactors} WHERE ${secondFactors.userId} = ${users.id} AND ${secondFactors.secretSealed} IS NOT NULL`})`,
  createdAt: users.createdAt,
};

/** Users are listed newest first; UUIDv7 IDs sort by creation, so the ID is the cursor. */
const cursorSchema = z.strictObject({ id: z.uuid() });

function toAdminUser(row: Omit<AdminUser, 'createdAt'> & { createdAt: Date }): AdminUser {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

/** `%` and `_` in a search are literal characters, not wildcards. */
function escapeLike(text: string): string {
  return text.replaceAll(/[\\%_]/g, (character) => `\\${character}`);
}

/** Each word is somewhere in the email or the name, so "Олена Коваль" finds both orders. */
function matches(q: string): SQL | undefined {
  return and(
    ...q.split(/\s+/).map((word) => {
      const pattern = `%${escapeLike(word)}%`;
      return or(ilike(users.email, pattern), sql`${fullName(users)} ILIKE ${pattern}`);
    }),
  );
}

function notFound(): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such user.' });
}

type Refusal = RoleChangeRefusal | 'own_second_factor';

function refusalProblem(refusal: Refusal): ProblemException {
  switch (refusal) {
    case 'own_role':
      return new ProblemException(HttpStatus.FORBIDDEN, {
        code: 'own_role',
        detail: 'You cannot change your own role.',
      });
    case 'own_second_factor':
      return new ProblemException(HttpStatus.FORBIDDEN, {
        code: 'own_second_factor',
        detail: 'You cannot remove your own second factor; set up a new one instead.',
      });
    case 'forbidden':
      return new ProblemException(HttpStatus.FORBIDDEN, {
        code: 'forbidden',
        detail: 'You do not have permission to do this.',
      });
    case 'not_found':
      return notFound();
    case 'last_admin':
      return new ProblemException(HttpStatus.CONFLICT, {
        code: 'last_admin',
        detail: 'The shop must keep at least one admin.',
      });
    case 'email_not_verified':
      return new ProblemException(HttpStatus.CONFLICT, {
        code: 'email_not_verified',
        detail: 'This user must verify their email before getting a staff role.',
      });
  }
}

interface LockedUser {
  readonly id: string;
  readonly role: Role;
}

/** The acting admin and the person, locked in ID order (no deadlocks). */
function lockBoth(actorId: string, userId: string, tx: Transaction): Promise<LockedUser[]> {
  return tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(inArray(users.id, [actorId, userId]))
    .orderBy(users.id)
    .for('update');
}

/** The actor's role may have changed since the request was authorized (#95). */
function mayManage(locked: readonly LockedUser[], actorId: string): boolean {
  const actor = locked.find((row) => row.id === actorId);
  return actor !== undefined && hasPermission(actor.role, 'users:manage');
}

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);
  private readonly roleChanges = new SerialQueue();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SecondFactorChanges) private readonly secondFactorChanges: SecondFactorChanges,
    @Inject(PasswordResetService) private readonly passwordReset: PasswordResetService,
  ) {}

  async list(query: AdminUserListQuery): Promise<AdminUserList> {
    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema).id;
    const rows = await this.db
      .select(ADMIN_USER_COLUMNS)
      .from(users)
      .where(
        and(
          query.role === undefined ? undefined : inArray(users.role, query.role),
          query.q === undefined ? undefined : matches(query.q),
          after === undefined ? undefined : lt(users.id, after),
        ),
      )
      .orderBy(desc(users.id))
      // One extra row tells whether another page follows.
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toAdminUser),
      nextCursor:
        rows.length > query.limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  async get(userId: string): Promise<AdminUser> {
    const [user] = await this.db.select(ADMIN_USER_COLUMNS).from(users).where(eq(users.id, userId));
    if (user === undefined) throw notFound();
    return toAdminUser(user);
  }

  /**
   * ADR 0013: nobody changes their own role, and the shop never loses its last admin. The
   * user's sessions end, so the new role's session lifetime applies (ADR 0012).
   */
  /**
   * Logs a refused admin action (who, on whom, why), then returns its problem (#145). A log
   * line, not an audit row: the audit log records changes, and nothing changed.
   */
  private refused(
    refusal: Refusal,
    action: 'change_role' | 'revoke_sessions' | 'reset_second_factor',
    actorId: string,
    targetId: string,
  ): ProblemException {
    this.logger.warn({ actorId, targetId, action, reason: refusal }, 'Admin action refused');
    return refusalProblem(refusal);
  }

  async changeRole(actor: User, userId: string, role: Role, requestId: string): Promise<AdminUser> {
    if (actor.id === userId) throw this.refused('own_role', 'change_role', actor.id, userId);
    // Queued in this instance first, so a burst of role changes waiting on the same admin rows
    // holds no database connections (#74); the row locks below still serialize instances.
    return this.roleChanges.run(() =>
      this.db.transaction(async (tx) => {
        // Lock the actor, the target and every admin, in ID order (no deadlocks), so two admins
        // demoting each other at the same time cannot both succeed.
        const locked = await tx
          .select(ADMIN_USER_COLUMNS)
          .from(users)
          .where(or(inArray(users.id, [actor.id, userId]), eq(users.role, 'admin')))
          .orderBy(users.id)
          .for('update');

        // The actor's role may have changed since the request was authorized.
        const current = locked.find((row) => row.id === actor.id);
        const target = locked.find((row) => row.id === userId);
        const refusal = roleChangeRefusal({
          actorId: actor.id,
          actorCanManage: current !== undefined && hasPermission(current.role, 'users:manage'),
          target,
          newRole: role,
          adminCount: locked.filter((row) => row.role === 'admin').length,
        });
        if (refusal !== undefined) throw this.refused(refusal, 'change_role', actor.id, userId);
        // Checked above: target is defined when there is no refusal.
        if (target === undefined) throw notFound();
        if (target.role === role) return toAdminUser(target);

        await tx.update(users).set({ role }).where(eq(users.id, userId));
        // Customers have no second factor: a later promotion starts without an old one (0037).
        if (role === 'customer') {
          await tx.delete(secondFactors).where(eq(secondFactors.userId, userId));
        }
        const losesSecondFactor = role === 'customer' && target.secondFactor;
        await this.sessions.revokeAllForUser(userId, tx);
        await this.audit.record(
          {
            action: 'user.role_changed',
            entityType: 'user',
            entityId: userId,
            changes: {
              role: { from: target.role, to: role },
              ...(losesSecondFactor && { secondFactor: { from: true, to: false } }),
            },
          },
          { actorId: actor.id, requestId },
          tx,
        );
        return toAdminUser({
          ...target,
          role,
          secondFactor: role !== 'customer' && target.secondFactor,
        });
      }),
    );
  }

  /** Signs a user out of every device, e.g. after a lost phone or a suspected break-in. */
  async revokeSessions(actor: User, userId: string, requestId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // The person's row too: a sign-in or password change under way finishes first, and its new
      // session ends here as well (#477 V6).
      const locked = await lockBoth(actor.id, userId, tx);
      if (!mayManage(locked, actor.id)) {
        throw this.refused('forbidden', 'revoke_sessions', actor.id, userId);
      }
      if (!locked.some((row) => row.id === userId)) throw notFound();
      await this.sessions.revokeAllForUser(userId, tx);
      await this.audit.record(
        { action: 'user.sessions_revoked', entityType: 'user', entityId: userId },
        { actorId: actor.id, requestId },
        tx,
      );
    });
  }

  /**
   * Removes a colleague's second factor, e.g. after a lost phone, ends their password and signs
   * them out (ADR 0037).
   * Not one's own: whoever passed it can set up a new one, and nobody should be able to switch
   * it off from a session left open.
   */
  async resetSecondFactor(actor: User, userId: string, requestId: string): Promise<void> {
    if (actor.id === userId) {
      throw this.refused('own_second_factor', 'reset_second_factor', actor.id, userId);
    }
    await this.db.transaction(async (tx) => {
      const locked = await lockBoth(actor.id, userId, tx);
      if (!mayManage(locked, actor.id)) {
        throw this.refused('forbidden', 'reset_second_factor', actor.id, userId);
      }
      if (!locked.some((row) => row.id === userId)) throw notFound();
      await removeSecondFactor(userId, {
        tx,
        sessions: this.sessions,
        changes: this.secondFactorChanges,
        passwordReset: this.passwordReset,
        by: { actorId: actor.id, requestId },
      });
    });
  }
}
