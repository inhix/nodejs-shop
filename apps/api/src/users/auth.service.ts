import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { PASSWORD_ERROR_CODES } from '@shop/contracts';
import type {
  ActiveSessionList,
  ChangePasswordRequest,
  LoginRequest,
  PasswordResetConfirmRequest,
  RegisterRequest,
  Session,
  User,
} from '@shop/contracts';
import { and, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import type { ClientInfo, RequestAuth } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { emailKey, loginAccountKey, RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidationProblemException } from '../http/validation.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { BREACHED_PASSWORD_CHECKER } from './breached-passwords.js';
import { EmailVerificationService } from './email-verification.service.js';
import type { BreachedPasswordChecker } from './breached-passwords.js';
import { incorrectCurrentPassword } from './current-password.js';
import { hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from './password.js';
import { invalidPasswordResetToken, PasswordResetService } from './password-reset.service.js';
import { secondFactorRequired } from './second-factor-problems.js';
import { sessionEnded } from './session-ended.js';
import { SESSION_STORE } from './session.store.js';
import type { CreatedSession, SessionStore } from './session.store.js';
import { USER_COLUMNS } from './user-columns.js';
import { userPasswordChanged, userStaffPasswordGuessed } from './users.events.js';
import type { PasswordChange } from './users.events.js';
import { users } from './users.schema.js';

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

/**
 * The same password again (#336): it would change nothing and still sign out every other device
 * ("Вийти на всіх інших пристроях" does that), so it is almost certainly a mistake.
 */
function unchangedPassword(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/newPassword',
      code: PASSWORD_ERROR_CODES.unchanged,
      detail: 'The new password is the current one.',
    },
  ]);
}

/**
 * Staff whose session has only the password, as after signing in to the storefront, enter their
 * code before changing the password or ending sessions (ADR 0037, #593): a stolen password must not
 * shut its owner out. Someone who has no second factor yet has no code to give.
 */
function requireCodeEntered({ secondFactor }: RequestAuth): void {
  if (secondFactor === 'required') throw secondFactorRequired();
}

@Injectable()
export class AuthService {
  /** Sign-ins and what changes them are logged with the user ID and IP, never the email (#88, D3). */
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(BREACHED_PASSWORD_CHECKER) private readonly breachedPasswords: BreachedPasswordChecker,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(EmailVerificationService) private readonly verification: EmailVerificationService,
    @Inject(PasswordResetService) private readonly passwordReset: PasswordResetService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * Creates a customer account and its first session, in one transaction, which also ends the
   * session this browser had (`previousSessionId`, #593).
   */
  async register(
    request: RegisterRequest,
    client: ClientInfo,
    previousSessionId?: string,
  ): Promise<Session> {
    // Counted before any work: also limits probing which emails are taken (ADR 0014).
    await this.rateLimiter.consume(RATE_LIMITS.registrationsPerIp, clientKey(client.ip));
    await this.rejectIfBreached(request.password, '/password');
    const { userAgent } = client;
    // Hashing takes tens of milliseconds; do it before the transaction opens.
    const passwordHash = await hashPassword(request.password);
    try {
      const session = await this.db.transaction(async (tx) => {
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
        if (previousSessionId !== undefined) await this.sessions.revoke(previousSessionId, tx);
        // The verification email (#267), sent by the worker after commit.
        await this.verification.request(user.id, tx);
        return toSession(created, user);
      });
      this.logger.log({ userId: session.user.id, ip: client.ip }, 'Account created');
      return session;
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

  /** A new verification link for the signed-in user: one a minute, five a day (#267). */
  async resendVerification(userId: string): Promise<void> {
    await this.rateLimiter.consume(RATE_LIMITS.verificationEmailsPerUserMinute, userId);
    await this.rateLimiter.consume(RATE_LIMITS.verificationEmailsPerUserDay, userId);
    await this.verification.resend(userId);
  }

  /** The token from a verification link, for the signed-in user's own account (#267, #476). */
  verifyEmail(userId: string, token: string): Promise<void> {
    return this.verification.verify(userId, token);
  }

  /**
   * Emails a reset link if an account has this email. The caller learns nothing either way:
   * both limits count every request, and the answer is the same. The two paths differ by one
   * small insert; registration reveals a taken email anyway (ADR 0012).
   */
  async requestPasswordReset(email: string, client: ClientInfo): Promise<void> {
    await this.rateLimiter.consume(RATE_LIMITS.passwordResetsPerIp, clientKey(client.ip));
    await this.rateLimiter.consume(RATE_LIMITS.passwordResetsPerEmail, emailKey(email));
    const userId = await this.passwordReset.findUserId(email);
    if (userId === undefined) return;
    await this.passwordReset.request(userId);
    this.logger.log({ userId, ip: client.ip }, 'Password reset requested');
  }

  /**
   * Sets a new password from a reset link (ADR 0012): the token is used once, and every session
   * of the user ends in the same transaction; the user signs in again. The token is checked
   * before the breached-password check and the hash, so a dead link costs no Argon2 work, and
   * a breached password does not use the link up.
   *
   * The failed sign-ins of this email from this address are then forgotten, or the new password
   * would be refused for up to 15 minutes (#427 O4). That gives a guesser nothing: it takes a live
   * link from the mailbox, and whoever has that can set the password without guessing. Other
   * addresses, the IP's own limit and the staff warning keep their counts.
   */
  async confirmPasswordReset(
    request: PasswordResetConfirmRequest,
    client: ClientInfo,
  ): Promise<void> {
    if (!(await this.passwordReset.isLive(request.token))) throw invalidPasswordResetToken();
    await this.rejectIfBreached(request.newPassword, '/newPassword');
    const passwordHash = await hashPassword(request.newPassword);
    const user = await this.db.transaction(async (tx) => {
      const consumed = await this.passwordReset.consume(request.token, passwordHash, tx);
      if (consumed !== undefined) {
        await this.sessions.revokeAllForUser(consumed.id, tx);
        await this.announcePasswordChange(consumed.id, 'reset', tx);
      }
      return consumed;
    });
    // Used or expired while the password was being hashed.
    if (user === undefined) throw invalidPasswordResetToken();
    await this.rateLimiter.reset(
      RATE_LIMITS.loginFailuresPerAccount,
      loginAccountKey(user.email, clientKey(client.ip)),
    );
    this.logger.log({ userId: user.id, ip: client.ip }, 'Password reset');
  }

  /**
   * Always creates a new session (no session fixation). Only failed attempts count toward the
   * limits (ADR 0014): each attempt takes a slot before the password is checked, so parallel
   * guesses cannot pass the limit, and a successful one gives its slot back (ADR 0016).
   *
   * The session this browser had (`previousSessionId`) ends with it, or it would stay valid with
   * nobody left to end it (#593). A refused sign-in leaves it alone.
   */
  async login(
    request: LoginRequest,
    client: ClientInfo,
    previousSessionId?: string,
  ): Promise<Session> {
    const ipKey = clientKey(client.ip);
    const accountKey = loginAccountKey(request.email, ipKey);
    // The IP first: an attempt the IP limit refuses creates no email + IP window, so refused
    // attempts cannot fill the in-memory fallback during a Redis outage (#98).
    await this.rateLimiter.consume(RATE_LIMITS.loginFailuresPerIp, ipKey);
    try {
      await this.rateLimiter.consume(RATE_LIMITS.loginFailuresPerAccount, accountKey);
    } catch (error) {
      await this.rateLimiter.release(RATE_LIMITS.loginFailuresPerIp, ipKey);
      throw error;
    }

    let account: (User & { passwordHash: string }) | undefined;
    let signedIn: Session | undefined;
    /** The staff account whose cross-IP window this attempt took a slot in, if any. */
    let staffKey: string | undefined;
    let staffAttempts: number | undefined;
    try {
      [account] = await this.db
        .select({ ...USER_COLUMNS, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.email, request.email))
        .limit(1);
      if (account !== undefined && account.role !== 'customer') {
        // Before the password is checked (ADR 0016). Never refuses (#423 M9). Customers have none.
        staffKey = account.id;
        staffAttempts = (
          await this.rateLimiter.count(RATE_LIMITS.staffLoginFailuresPerAccount, staffKey)
        )?.count;
      }
      const valid =
        account === undefined
          ? await verifyAgainstDummy(request.password).then(() => false)
          : await verifyPassword(account.passwordHash, request.password);
      signedIn =
        valid && account !== undefined
          ? await this.signIn(account, request, client, previousSessionId)
          : undefined;
    } catch (error) {
      // Not a wrong password (the database was busy): only failures count, so the slots go back,
      // as changePassword does (ADR 0016, #139).
      await this.rateLimiter.release(RATE_LIMITS.loginFailuresPerIp, ipKey);
      await this.rateLimiter.release(RATE_LIMITS.loginFailuresPerAccount, accountKey);
      if (staffKey !== undefined) {
        await this.rateLimiter.release(RATE_LIMITS.staffLoginFailuresPerAccount, staffKey);
      }
      throw error;
    }
    if (signedIn === undefined) {
      this.logger.log({ userId: account?.id ?? null, ip: client.ip }, 'Sign-in failed');
      if (
        account !== undefined &&
        staffAttempts !== undefined &&
        staffAttempts >= RATE_LIMITS.staffLoginFailuresPerAccount.limit
      ) {
        await this.alertAboutGuessing(account, client);
      }
      throw invalidCredentials();
    }
    await this.rateLimiter.release(RATE_LIMITS.loginFailuresPerIp, ipKey);
    await this.rateLimiter.reset(RATE_LIMITS.loginFailuresPerAccount, accountKey);
    if (staffKey !== undefined) {
      // Given back, never reset: an attack under way keeps its count (ADR 0014).
      await this.rateLimiter.release(RATE_LIMITS.staffLoginFailuresPerAccount, staffKey);
    }
    this.logger.log({ userId: signedIn.user.id, ip: client.ip }, 'Sign-in succeeded');
    return signedIn;
  }

  /**
   * Somebody keeps trying passwords on a staff account, from many addresses. Called for every failed
   * attempt at or over the limit: the real person signing in never causes it (#678). The alert has
   * its own limit, as the attempts' count is no safe sign of the first one: a sign-in under way
   * holds a slot for a moment (#686 C3).
   *
   * Never throws: the answer must be the same as for any wrong password (ADR 0012).
   */
  private async alertAboutGuessing(account: User, client: ClientInfo): Promise<void> {
    const once = RATE_LIMITS.staffGuessingAlertsPerAccount;
    const alerts = await this.rateLimiter.count(once, account.id);
    if (alerts !== undefined && alerts.count > once.limit) return;
    const policy = RATE_LIMITS.staffLoginFailuresPerAccount;
    this.logger.warn(
      {
        event: 'staff_login_failures_across_ips',
        userId: account.id,
        role: account.role,
        failures: policy.limit,
        windowMinutes: policy.windowMs / 60_000,
        ip: client.ip,
      },
      'Many failed logins on one staff account from many IPs',
    );
    try {
      await this.outbox.write(
        userStaffPasswordGuessed,
        { aggregateType: 'user', aggregateId: account.id, payload: { userId: account.id } },
        this.db,
      );
    } catch (error) {
      this.logger.error({ err: error, userId: account.id }, 'Could not send the guessing alert');
      // The next wrong password tries again.
      await this.rateLimiter.reset(once, account.id);
    }
  }

  /**
   * The session for a verified password. The password was checked without a lock, which takes
   * tens of milliseconds; a password or role change may have committed meanwhile. So the user
   * row is locked and read again here: a changed hash refuses the sign-in (`undefined`), and
   * the session gets the role the user has now (#91).
   */
  private async signIn(
    verified: User & { passwordHash: string },
    request: LoginRequest,
    client: ClientInfo,
    previousSessionId: string | undefined,
  ): Promise<Session | undefined> {
    const upgradedHash = needsRehash(verified.passwordHash)
      ? await hashPassword(request.password)
      : undefined;
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ user: USER_COLUMNS, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, verified.id))
        // FOR SHARE blocks a password or role change until the session exists; that change
        // then ends it. A hash upgrade writes the row, so it needs the stronger lock.
        .for(upgradedHash === undefined ? 'share' : 'no key update');
      if (current?.passwordHash !== verified.passwordHash) return undefined;
      const { user } = current;
      if (upgradedHash !== undefined) {
        await tx.update(users).set({ passwordHash: upgradedHash }).where(eq(users.id, user.id));
      }
      const created = await this.sessions.create(
        { userId: user.id, role: user.role, userAgent: client.userAgent },
        tx,
      );
      if (previousSessionId !== undefined) await this.sessions.revoke(previousSessionId, tx);
      return toSession(created, user);
    });
  }

  async logout({ user, sessionId }: RequestAuth, client: ClientInfo): Promise<void> {
    await this.sessions.revoke(sessionId);
    this.logger.log({ userId: user.id, ip: client.ip }, 'Signed out');
  }

  /**
   * ADR 0012: a new password ends every session of the user, and this device gets a new one,
   * in one transaction. The new one has passed the second factor only if this one had (0037), and
   * then ends when this one would have: only a new code starts another 12 hours (#575).
   */
  async changePassword(
    auth: RequestAuth,
    request: ChangePasswordRequest,
    client: ClientInfo,
  ): Promise<Session> {
    requireCodeEntered(auth);
    const { user, secondFactor, sessionId, expiry } = auth;
    // A stolen session must not be able to guess the current password without limit. The
    // attempt is counted first; only a wrong current password keeps its slot (ADR 0016).
    await this.rateLimiter.consume(RATE_LIMITS.passwordChangeFailuresPerUser, user.id);
    let wrongPassword = false;
    let slotTaken = false;
    let done = false;
    try {
      const [account] = await this.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      if (
        account === undefined ||
        !(await verifyPassword(account.passwordHash, request.currentPassword))
      ) {
        wrongPassword = true;
        throw incorrectCurrentPassword();
      }
      // Compared only once the current password is verified, so it reveals nothing.
      if (request.newPassword === request.currentPassword) throw unchangedPassword();
      await this.rejectIfBreached(request.newPassword, '/newPassword');
      // Each change sends an email (#613). Taken before the change, so parallel ones cannot pass the
      // limit, and given back below unless the password really changed.
      await this.rateLimiter.consume(RATE_LIMITS.passwordChangesPerUser, user.id);
      slotTaken = true;

      const passwordHash = await hashPassword(request.newPassword);
      const changed = await this.db.transaction(async (tx) => {
        // Only if the password is still the one just verified: two changes at once cannot
        // overwrite each other, and the role is the user's current one (#91).
        const [updated] = await tx
          .update(users)
          // An emailed reset link keeps working: whoever knows the password could otherwise
          // change it again and again to keep the owner of the address out (#484 Y1).
          .set({ passwordHash })
          .where(and(eq(users.id, user.id), eq(users.passwordHash, account.passwordHash)))
          .returning(USER_COLUMNS);
        if (updated === undefined) return undefined;
        // Signed out everywhere while this ran: no new session, and no new password (#477 V6).
        if (!(await this.sessions.isLive(sessionId, tx))) throw sessionEnded();
        await this.sessions.revokeAllForUser(user.id, tx);
        await this.announcePasswordChange(user.id, 'changed', tx);
        const created = await this.sessions.create(
          {
            userId: user.id,
            role: updated.role,
            userAgent: client.userAgent,
            secondFactorPassed: secondFactor === 'verified',
            absoluteLimit: secondFactor === 'verified' ? expiry.absoluteExpiresAt : null,
          },
          tx,
        );
        return toSession(created, updated);
      });
      if (changed === undefined) {
        wrongPassword = true;
        throw incorrectCurrentPassword();
      }
      done = true;
      this.logger.log({ userId: user.id, ip: client.ip }, 'Password changed');
      return changed;
    } finally {
      if (wrongPassword) {
        this.logger.log(
          { userId: user.id, ip: client.ip },
          'Password change refused: wrong current password',
        );
      }
      if (!wrongPassword) {
        await this.rateLimiter.release(RATE_LIMITS.passwordChangeFailuresPerUser, user.id);
      }
      if (slotTaken && !done) {
        await this.rateLimiter.release(RATE_LIMITS.passwordChangesPerUser, user.id);
      }
    }
  }

  async listSessions(userId: string, currentSessionId: string): Promise<ActiveSessionList> {
    return { items: await this.sessions.listActive(userId, currentSessionId) };
  }

  /**
   * "Вийти на всіх інших пристроях": all of them, listed or not (#484 Y3). The user's row is locked
   * first, so a sign-in under way finishes and its session ends too, as when staff do it.
   */
  async revokeOtherSessions(auth: RequestAuth): Promise<void> {
    requireCodeEntered(auth);
    const userId = auth.user.id;
    await this.db.transaction(async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for('no key update');
      await this.sessions.revokeOthers(userId, auth.sessionId, tx);
    });
  }

  /** Another user's session answers 404 like an unknown one, so IDs cannot be probed. */
  async revokeSession(auth: RequestAuth, sessionId: string): Promise<void> {
    requireCodeEntered(auth);
    if (!(await this.sessions.revokeOwn(auth.user.id, sessionId))) {
      throw new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such session.' });
    }
  }

  /** The email that tells the account's owner (#588), sent by the worker after commit. */
  private async announcePasswordChange(
    userId: string,
    change: PasswordChange,
    tx: Transaction,
  ): Promise<void> {
    await this.outbox.write(
      userPasswordChanged,
      { aggregateType: 'user', aggregateId: userId, payload: { userId, change } },
      tx,
    );
  }

  private async rejectIfBreached(password: string, pointer: string): Promise<void> {
    // Fails open: when HIBP cannot be asked, the password is accepted (#145).
    if ((await this.breachedPasswords.check(password)) === 'breached') {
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
