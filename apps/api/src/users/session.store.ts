import { Inject, Injectable } from '@nestjs/common';
import { MAX_LISTED_SESSIONS } from '@shop/contracts';
import type { ActiveSession, Role, SecondFactorState } from '@shop/contracts';
import { and, desc, eq, gt, inArray, isNull, lte, ne, or } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import type { RequestAuth } from '../http/access.js';
import {
  extendedExpiry,
  hashSessionToken,
  initialExpiry,
  newSessionToken,
  SESSION_LIFETIMES,
} from './session-policy.js';
import { USER_COLUMNS } from './user-columns.js';
import { secondFactors, sessions, users } from './users.schema.js';

export const SESSION_STORE = Symbol('SESSION_STORE');

const USER_AGENT_MAX_LENGTH = 256;

/** `last_seen_at` is written at most this often, so most requests write nothing (#95). */
export const LAST_SEEN_RESOLUTION_MS = 60 * 60 * 1000;

export interface NewSession {
  readonly userId: string;
  readonly role: Role;
  readonly userAgent: string | undefined;
  /** Whether the session starts out past the second factor (ADR 0037). Default: it does not. */
  readonly secondFactorPassed?: boolean;
  /** The absolute limit of the session this one replaces, when no new code was entered (#575). */
  readonly absoluteLimit?: Date | null;
}

export interface CreatedSession {
  /** Returned to the client once; only its hash is stored. */
  readonly token: string;
  readonly sessionId: string;
  readonly expiresAt: Date;
}

/**
 * Where sessions live (ADR 0012). Postgres today; a Redis cache in front of it is the measured
 * upgrade path, so callers depend on this interface only.
 */
export interface SessionStore {
  /** Pass the caller's transaction to create the session together with other writes. */
  create(session: NewSession, executor?: DbExecutor): Promise<CreatedSession>;
  /**
   * The user and session behind a token, or `undefined` when it is unknown, expired, or past
   * its absolute limit. Extends the session when less than half of its idle window is left,
   * and returns the expiry as it is after that.
   */
  authenticate(token: string): Promise<RequestAuth | undefined>;
  revoke(sessionId: string, executor?: DbExecutor): Promise<void>;
  /** Ends a session only if it belongs to the user; false when it does not or is unknown. */
  revokeOwn(userId: string, sessionId: string, executor?: DbExecutor): Promise<boolean>;
  /** Whether the session still exists and has not expired. */
  isLive(sessionId: string, executor?: DbExecutor): Promise<boolean>;
  /** Ends every session of the user, e.g. on a password change. */
  revokeAllForUser(userId: string, executor?: DbExecutor): Promise<void>;
  /** Ends every session of the user but this one. */
  revokeOthers(userId: string, sessionId: string, executor?: DbExecutor): Promise<void>;
  /** The user's active sessions, most recently used first, at most `MAX_LISTED_SESSIONS`. */
  listActive(userId: string, currentSessionId: string): Promise<ActiveSession[]>;
  /**
   * Deletes up to `limit` sessions that are no longer active at `now`; returns how many.
   * Callers repeat it until it returns less than `limit`, so no single statement runs long.
   */
  deleteExpired(now: Date, limit: number): Promise<number>;
}

@Injectable()
export class PostgresSessionStore implements SessionStore {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async create(session: NewSession, executor: DbExecutor = this.db): Promise<CreatedSession> {
    const token = newSessionToken();
    const now = new Date();
    const expiry = initialExpiry(session.role, now, session.absoluteLimit);
    const [row] = await executor
      .insert(sessions)
      .values({
        tokenHash: hashSessionToken(token),
        userId: session.userId,
        expiresAt: expiry.expiresAt,
        absoluteExpiresAt: expiry.absoluteExpiresAt,
        lastSeenAt: now,
        userAgent: session.userAgent?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
        secondFactorPassedAt: session.secondFactorPassed === true ? now : null,
      })
      .returning({ id: sessions.id });
    if (row === undefined) throw new Error('Session insert returned no row');
    return { token, sessionId: row.id, expiresAt: expiry.expiresAt };
  }

  async authenticate(token: string): Promise<RequestAuth | undefined> {
    const now = new Date();
    const [row] = await this.db
      .select({
        sessionId: sessions.id,
        expiresAt: sessions.expiresAt,
        absoluteExpiresAt: sessions.absoluteExpiresAt,
        lastSeenAt: sessions.lastSeenAt,
        secondFactorPassedAt: sessions.secondFactorPassedAt,
        // Null for an account without one, and while its first set-up is not confirmed.
        secondFactorSecret: secondFactors.secretSealed,
        user: USER_COLUMNS,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .leftJoin(secondFactors, eq(secondFactors.userId, users.id))
      .where(and(eq(sessions.tokenHash, hashSessionToken(token)), isActiveAt(now)))
      .limit(1);
    if (row === undefined) return undefined;
    // Sessions are created with the role the user has at that moment (#91). A staff or admin
    // session without the absolute limit their role requires is a leftover: end it.
    if (row.absoluteExpiresAt === null && SESSION_LIFETIMES[row.user.role].absoluteMs !== null) {
      await this.revoke(row.sessionId);
      return undefined;
    }

    const expiresAt = extendedExpiry(row.user.role, row, now);
    const seenLongAgo = now.getTime() - row.lastSeenAt.getTime() >= LAST_SEEN_RESOLUTION_MS;
    if (expiresAt !== undefined || seenLongAgo) {
      await this.db
        .update(sessions)
        .set({ ...(expiresAt !== undefined && { expiresAt }), lastSeenAt: now })
        .where(eq(sessions.id, row.sessionId));
    }
    return {
      user: row.user,
      sessionId: row.sessionId,
      expiry: { expiresAt: expiresAt ?? row.expiresAt, absoluteExpiresAt: row.absoluteExpiresAt },
      secondFactor: secondFactorState(
        row.user.role,
        row.secondFactorSecret,
        row.secondFactorPassedAt,
      ),
    };
  }

  async revoke(sessionId: string, executor: DbExecutor = this.db): Promise<void> {
    await executor.delete(sessions).where(eq(sessions.id, sessionId));
  }

  async isLive(sessionId: string, executor: DbExecutor = this.db): Promise<boolean> {
    const rows = await executor
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), isActiveAt(new Date())));
    return rows.length > 0;
  }

  async revokeOwn(
    userId: string,
    sessionId: string,
    executor: DbExecutor = this.db,
  ): Promise<boolean> {
    const deleted = await executor
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
      .returning({ id: sessions.id });
    return deleted.length > 0;
  }

  async revokeAllForUser(userId: string, executor: DbExecutor = this.db): Promise<void> {
    await executor.delete(sessions).where(eq(sessions.userId, userId));
  }

  async revokeOthers(
    userId: string,
    sessionId: string,
    executor: DbExecutor = this.db,
  ): Promise<void> {
    await executor
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId)));
  }

  async listActive(userId: string, currentSessionId: string): Promise<ActiveSession[]> {
    const now = new Date();
    const rows = await this.db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isActiveAt(now)))
      .orderBy(desc(sessions.lastSeenAt), desc(sessions.id))
      .limit(MAX_LISTED_SESSIONS);
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      userAgent: row.userAgent,
      current: row.id === currentSessionId,
    }));
  }

  async deleteExpired(now: Date, limit: number): Promise<number> {
    // `expires_at <= now` is exactly "not active" (isActiveAt): a CHECK keeps expires_at at or
    // before absolute_expires_at, so a session past its absolute limit is past expires_at too.
    // SKIP LOCKED: rows another run is deleting right now are left to it.
    const batch = this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(lte(sessions.expiresAt, now))
      .limit(limit)
      .for('update', { skipLocked: true });
    const deleted = await this.db
      .delete(sessions)
      .where(inArray(sessions.id, batch))
      .returning({ id: sessions.id });
    return deleted.length;
  }
}

function secondFactorState(
  role: Role,
  secretSealed: string | null,
  passedAt: Date | null,
): SecondFactorState {
  // Customers have none; a role change removes it and ends the sessions.
  if (role === 'customer') return 'off';
  if (secretSealed === null) return 'setup_required';
  return passedAt === null ? 'required' : 'verified';
}

/** Not expired and not past the absolute limit. */
function isActiveAt(now: Date) {
  return and(
    gt(sessions.expiresAt, now),
    or(isNull(sessions.absoluteExpiresAt), gt(sessions.absoluteExpiresAt, now)),
  );
}
