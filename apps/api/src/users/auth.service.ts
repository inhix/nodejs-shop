import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { PASSWORD_ERROR_CODES } from '@shop/contracts';
import type {
  ActiveSessionList,
  ChangePasswordRequest,
  LoginRequest,
  RegisterRequest,
  Session,
  User,
} from '@shop/contracts';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import type { ClientInfo } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { loginAccountKey, RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidationProblemException } from '../http/validation.js';
import { BREACHED_PASSWORD_CHECKER } from './breached-passwords.js';
import type { BreachedPasswordChecker } from './breached-passwords.js';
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
    @Inject(BREACHED_PASSWORD_CHECKER) private readonly breachedPasswords: BreachedPasswordChecker,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  /** Creates a customer account and its first session, in one transaction. */
  async register(request: RegisterRequest, client: ClientInfo): Promise<Session> {
    // Counted before any work: also limits probing which emails are taken (ADR 0014).
    await this.rateLimiter.consume(RATE_LIMITS.registrationsPerIp, client.ip);
    await this.rejectIfBreached(request.password, '/password');
    const { userAgent } = client;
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

  /**
   * Always creates a new session (no session fixation). Only failed attempts count toward the
   * limits (ADR 0014); a success clears the email + IP window.
   */
  async login(request: LoginRequest, client: ClientInfo): Promise<Session> {
    const accountKey = loginAccountKey(request.email, client.ip);
    await this.rateLimiter.assertNotLimited(RATE_LIMITS.loginFailuresPerIp, client.ip);
    await this.rateLimiter.assertNotLimited(RATE_LIMITS.loginFailuresPerAccount, accountKey);

    const [account] = await this.db
      .select({ ...USER_COLUMNS, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, request.email))
      .limit(1);
    const valid =
      account === undefined
        ? await verifyAgainstDummy(request.password).then(() => false)
        : await verifyPassword(account.passwordHash, request.password);
    if (account === undefined || !valid) {
      await this.rateLimiter.recordFailure(RATE_LIMITS.loginFailuresPerIp, client.ip);
      await this.rateLimiter.recordFailure(RATE_LIMITS.loginFailuresPerAccount, accountKey);
      throw invalidCredentials();
    }
    await this.rateLimiter.reset(RATE_LIMITS.loginFailuresPerAccount, accountKey);

    const { userAgent } = client;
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

  /**
   * ADR 0012: a new password ends every session of the user, and this device gets a new one,
   * in one transaction. A wrong current password is a field error (400), not a 401 or 403:
   * the user is signed in and allowed to do this; one value they typed is wrong.
   */
  async changePassword(
    user: User,
    request: ChangePasswordRequest,
    userAgent: string | undefined,
  ): Promise<Session> {
    // A stolen session must not be able to guess the current password without limit.
    await this.rateLimiter.assertNotLimited(RATE_LIMITS.passwordChangeFailuresPerUser, user.id);
    const [account] = await this.db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (
      account === undefined ||
      !(await verifyPassword(account.passwordHash, request.currentPassword))
    ) {
      await this.rateLimiter.recordFailure(RATE_LIMITS.passwordChangeFailuresPerUser, user.id);
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: '/currentPassword',
          code: PASSWORD_ERROR_CODES.incorrect,
          detail: 'The current password is incorrect.',
        },
      ]);
    }
    await this.rejectIfBreached(request.newPassword, '/newPassword');

    const passwordHash = await hashPassword(request.newPassword);
    return this.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      await this.sessions.revokeAllForUser(user.id, tx);
      const created = await this.sessions.create(
        { userId: user.id, role: user.role, userAgent },
        tx,
      );
      return toSession(created, user);
    });
  }

  async listSessions(userId: string, currentSessionId: string): Promise<ActiveSessionList> {
    return { items: await this.sessions.listActive(userId, currentSessionId) };
  }

  /** Another user's session answers 404 like an unknown one, so IDs cannot be probed. */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    if (!(await this.sessions.revokeOwn(userId, sessionId))) {
      throw new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such session.' });
    }
  }

  private async rejectIfBreached(password: string, pointer: string): Promise<void> {
    if (await this.breachedPasswords.isBreached(password)) {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer,
          code: PASSWORD_ERROR_CODES.breached,
          detail: 'This password has appeared in a data breach. Choose another one.',
        },
      ]);
    }
  }
}
