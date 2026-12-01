import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { LoginRequest, RegisterRequest, Session, User } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from './password.js';
import { SESSION_STORE } from './session.store.js';
import type { CreatedSession, SessionStore } from './session.store.js';
import { users } from './users.schema.js';

/** The columns a `User` response is built from. */
const USER_COLUMNS = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  role: users.role,
  locale: users.locale,
};

function toSession(created: CreatedSession, user: User): Session {
  return { token: created.token, expiresAt: created.expiresAt.toISOString(), user };
}

/** The same answer for an unknown email and a wrong password (ADR 0012). */
function invalidCredentials(): ProblemException {
  return new ProblemException(HttpStatus.UNAUTHORIZED, {
    code: 'invalid_credentials',
    detail: 'The email or password is incorrect.',
  });
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
  ) {}

  /** Creates a customer account and its first session, in one transaction. */
  async register(request: RegisterRequest, userAgent: string | undefined): Promise<Session> {
    // Hashing takes tens of milliseconds; do it before the transaction opens.
    const passwordHash = await hashPassword(request.password);
    try {
      return await this.db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            email: request.email,
            passwordHash,
            firstName: request.firstName,
            lastName: request.lastName,
            locale: request.locale,
          })
          .returning(USER_COLUMNS);
        if (user === undefined) throw new Error('User insert returned no row');
        const created = await this.sessions.create(
          { userId: user.id, role: user.role, userAgent },
          tx,
        );
        return toSession(created, user);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_unique')) {
        // Shops commonly say so; rate limits (2e) limit using this to find accounts.
        throw new ProblemException(HttpStatus.CONFLICT, {
          code: 'email_taken',
          detail: 'An account with this email already exists.',
        });
      }
      throw error;
    }
  }

  /** Always creates a new session (no session fixation). */
  async login(request: LoginRequest, userAgent: string | undefined): Promise<Session> {
    const [account] = await this.db
      .select({ ...USER_COLUMNS, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, request.email))
      .limit(1);
    if (account === undefined) {
      await verifyAgainstDummy(request.password);
      throw invalidCredentials();
    }
    if (!(await verifyPassword(account.passwordHash, request.password))) {
      throw invalidCredentials();
    }

    const { passwordHash, ...user } = account;
    if (needsRehash(passwordHash)) {
      await this.db
        .update(users)
        .set({ passwordHash: await hashPassword(request.password) })
        .where(eq(users.id, user.id));
    }
    const created = await this.sessions.create({ userId: user.id, role: user.role, userAgent });
    return toSession(created, user);
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessions.revoke(sessionId);
  }
}
