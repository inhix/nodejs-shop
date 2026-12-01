import { Inject, Injectable } from '@nestjs/common';
import type { Role } from '@shop/contracts';
import { and, eq, gt, isNull, or } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import type { RequestAuth } from '../http/access.js';
import {
  extendedExpiry,
  hashSessionToken,
  initialExpiry,
  newSessionToken,
} from './session-policy.js';
import { sessions, users } from './users.schema.js';

export const SESSION_STORE = Symbol('SESSION_STORE');

const USER_AGENT_MAX_LENGTH = 256;

export interface NewSession {
  readonly userId: string;
  readonly role: Role;
  readonly userAgent: string | undefined;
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
   * its absolute limit. Extends the session when less than half of its idle window is left.
   */
  authenticate(token: string): Promise<RequestAuth | undefined>;
  revoke(sessionId: string): Promise<void>;
}

@Injectable()
export class PostgresSessionStore implements SessionStore {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async create(session: NewSession, executor: DbExecutor = this.db): Promise<CreatedSession> {
    const token = newSessionToken();
    const now = new Date();
    const expiry = initialExpiry(session.role, now);
    const [row] = await executor
      .insert(sessions)
      .values({
        tokenHash: hashSessionToken(token),
        userId: session.userId,
        expiresAt: expiry.expiresAt,
        absoluteExpiresAt: expiry.absoluteExpiresAt,
        lastSeenAt: now,
        userAgent: session.userAgent?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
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
        user: {
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          role: users.role,
          locale: users.locale,
        },
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(sessions.tokenHash, hashSessionToken(token)),
          gt(sessions.expiresAt, now),
          or(isNull(sessions.absoluteExpiresAt), gt(sessions.absoluteExpiresAt, now)),
        ),
      )
      .limit(1);
    if (row === undefined) return undefined;

    const expiresAt = extendedExpiry(row.user.role, row, now);
    if (expiresAt !== undefined) {
      await this.db
        .update(sessions)
        .set({ expiresAt, lastSeenAt: now })
        .where(eq(sessions.id, row.sessionId));
    }
    return { user: row.user, sessionId: row.sessionId };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
  }
}
