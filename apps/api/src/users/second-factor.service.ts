import { randomBytes } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { INCORRECT_SECOND_FACTOR_CODE } from '@shop/contracts';
import type {
  RecoveryCodes,
  SecondFactorConfirmed,
  SecondFactorSetup,
  SecondFactorStatus,
  Session,
  User,
} from '@shop/contracts';
import { and, count, eq, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import type { RequestAuth } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidationProblemException } from '../http/validation.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { TokenSealer } from '../platform/sealed-token.js';
import { incorrectCurrentPassword } from './current-password.js';
import { verifyPassword } from './password.js';
import { hashRecoveryCode, newRecoveryCodes, normalizeCode } from './recovery-codes.js';
import { SecondFactorChanges } from './second-factor-changes.js';
import { secretContext } from './second-factor-secret.js';
import { sessionEnded } from './session-ended.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';
import { base32, matchingStep, totpUri } from './totp.js';
import { USER_COLUMNS } from './user-columns.js';
import { userSecondFactorLimitReached } from './users.events.js';
import { secondFactorRecoveryCodes, secondFactors, users } from './users.schema.js';

/** Injection token: seals the authenticator secrets with `SECOND_FACTOR_KEY`. */
export const SECOND_FACTOR_SEALER = Symbol('SECOND_FACTOR_SEALER');

/** 160 bits, as RFC 4226 recommends. */
const SECRET_BYTES = 20;

/** The name authenticator apps show beside the email. */
const ISSUER = 'Магазин';

/** A code from the app, unlike a recovery code. */
const APP_CODE = /^\d{6}$/;

/** What a request did, for the audit log, and the browser its new session belongs to. */
export interface SecondFactorRequest {
  readonly requestId: string;
  readonly ip: string;
  readonly userAgent: string | undefined;
}

/** One answer for every wrong code: malformed, wrong, expired or already used. */
function incorrectCode(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/code',
      code: INCORRECT_SECOND_FACTOR_CODE,
      detail: 'The code is wrong, expired or already used.',
    },
  ]);
}

export function secondFactorRequired(): ProblemException {
  return new ProblemException(HttpStatus.FORBIDDEN, {
    code: 'second_factor_required',
    detail: 'Enter a code from your authenticator app to continue.',
  });
}

export function secondFactorSetupRequired(): ProblemException {
  return new ProblemException(HttpStatus.FORBIDDEN, {
    code: 'second_factor_setup_required',
    detail: 'Staff accounts need a second factor. Set yours up to continue.',
  });
}

function secondFactorOff(): ProblemException {
  return new ProblemException(HttpStatus.CONFLICT, {
    code: 'second_factor_off',
    detail: 'This account has no second factor.',
  });
}

/**
 * The second factor of staff and admin accounts (ADR 0037): an authenticator app and recovery
 * codes. Every transaction locks the user first, then the second factor, so it cannot deadlock
 * with a role change or a reset, and two uses of one code run one after the other.
 */
@Injectable()
export class SecondFactorService {
  private readonly logger = new Logger(SecondFactorService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(SecondFactorChanges) private readonly changes: SecondFactorChanges,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(SECOND_FACTOR_SEALER) private readonly sealer: TokenSealer,
  ) {}

  /** How many recovery codes still work: lost ones cannot be shown again, only replaced. */
  async status({ user, secondFactor }: RequestAuth): Promise<SecondFactorStatus> {
    if (secondFactor === 'required') throw secondFactorRequired();
    if (secondFactor !== 'verified') throw secondFactorOff();
    const [unused] = await this.db
      .select({ recoveryCodesLeft: count() })
      .from(secondFactorRecoveryCodes)
      .innerJoin(secondFactors, eq(secondFactors.id, secondFactorRecoveryCodes.secondFactorId))
      .where(and(eq(secondFactors.userId, user.id), isNull(secondFactorRecoveryCodes.usedAt)));
    return unused ?? { recoveryCodesLeft: 0 };
  }

  /** A new secret, kept beside the active one (if any) until a code from the app confirms it. */
  async start(auth: RequestAuth, currentPassword: string): Promise<SecondFactorSetup> {
    const { user } = auth;
    requireStaffPastSecondFactor(auth);
    const passwordHash = await this.checkPassword(user.id, currentPassword);
    const secret = randomBytes(SECRET_BYTES);
    const pendingSecretSealed = this.seal(user.id, secret);
    await this.db.transaction(async (tx) => {
      const current = await this.lockUser(user.id, tx);
      if (current.passwordHash !== passwordHash) throw incorrectCurrentPassword();
      await this.requireLiveSession(auth, tx);
      await tx
        .insert(secondFactors)
        .values({ userId: user.id, pendingSecretSealed })
        .onConflictDoUpdate({ target: secondFactors.userId, set: { pendingSecretSealed } });
    });
    return { secret: base32(secret), uri: totpUri(secret, ISSUER, user.email) };
  }

  /**
   * Makes the new secret the active one. Every session of the user ends, since none of them
   * passed this factor, and this device gets a new one that has.
   */
  async confirm(
    auth: RequestAuth,
    code: string,
    request: SecondFactorRequest,
  ): Promise<SecondFactorConfirmed> {
    requireStaffPastSecondFactor(auth);
    const userId = auth.user.id;
    return this.limitingWrongCodes(userId, request.ip, () =>
      this.db.transaction(async (tx) => {
        const { user } = await this.lockUser(userId, tx);
        await this.requireLiveSession(auth, tx);
        const factor = await this.lockFactor(userId, tx);
        const sealed = factor?.pendingSecretSealed ?? null;
        if (factor === undefined || sealed === null) {
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'second_factor_not_started',
            detail: 'Start the set-up first.',
          });
        }
        const step = matchingStep(this.open(userId, sealed), normalizeCode(code), new Date(), null);
        if (step === undefined) throw incorrectCode();
        await tx
          .update(secondFactors)
          .set({ secretSealed: sealed, pendingSecretSealed: null, lastUsedStep: step })
          .where(eq(secondFactors.id, factor.id));
        const recoveryCodes = await this.replaceRecoveryCodes(factor.id, tx);
        await this.sessions.revokeAllForUser(userId, tx);
        const session = await this.newSession(user, request, tx);
        await this.changes.record(
          factor.secretSealed === null ? 'enabled' : 'replaced',
          userId,
          { actorId: userId, requestId: request.requestId },
          tx,
        );
        return { session, recoveryCodes };
      }),
    );
  }

  /** Replaces the session with one staff routes accept (a new token when rights grow). */
  async verify(auth: RequestAuth, code: string, request: SecondFactorRequest): Promise<Session> {
    const userId = auth.user.id;
    return this.limitingWrongCodes(userId, request.ip, () =>
      this.db.transaction(async (tx) => {
        const { user } = await this.lockUser(userId, tx);
        const { usedRecoveryCode } = await this.useCode(userId, code, tx, { recoveryCodes: true });
        if (usedRecoveryCode) {
          await this.changes.record(
            'recovery_code_used',
            userId,
            { actorId: userId, requestId: request.requestId },
            tx,
          );
        }
        // Ended meanwhile (signed out elsewhere, reset by an admin): no new session either.
        if (!(await this.sessions.revokeOwn(userId, auth.sessionId, tx))) throw sessionEnded();
        return this.newSession(user, request, tx);
      }),
    );
  }

  /** New recovery codes for a code from the app; the earlier ones stop working. */
  async newRecoveryCodes(
    auth: RequestAuth,
    code: string,
    request: SecondFactorRequest,
  ): Promise<RecoveryCodes> {
    if (auth.secondFactor === 'required') throw secondFactorRequired();
    const userId = auth.user.id;
    return this.limitingWrongCodes(userId, request.ip, () =>
      this.db.transaction(async (tx) => {
        await this.lockUser(userId, tx);
        await this.requireLiveSession(auth, tx);
        const { factorId } = await this.useCode(userId, code, tx, { recoveryCodes: false });
        const recoveryCodes = await this.replaceRecoveryCodes(factorId, tx);
        await this.changes.record(
          'recovery_codes_replaced',
          userId,
          { actorId: userId, requestId: request.requestId },
          tx,
        );
        return { recoveryCodes };
      }),
    );
  }

  /**
   * Takes a slot before the code is checked and gives it back unless the code was wrong (ADR
   * 0016). Given back, never reset: the person signing in does not give a guesser a new budget.
   */
  private async limitingWrongCodes<T>(
    userId: string,
    ip: string,
    attempt: () => Promise<T>,
  ): Promise<T> {
    const policy = RATE_LIMITS.secondFactorFailuresPerUser;
    const window = await this.rateLimiter.consume(policy, userId);
    let wrongCode = false;
    try {
      return await attempt();
    } catch (error) {
      wrongCode = error instanceof ValidationProblemException;
      if (wrongCode) this.logger.log({ userId, ip }, 'Second factor code refused');
      if (wrongCode && window?.count === policy.limit) {
        // Only someone who knows the password gets this far.
        this.logger.warn(
          { event: 'second_factor_failures', userId, ip, failures: policy.limit },
          'Second factor limit reached: wrong codes on an account whose password was right',
        );
        // The last attempt before the limit refuses, so one alert per window (#477 V5). Not in the
        // attempt's transaction, which is rolled back.
        await this.outbox.write(
          userSecondFactorLimitReached,
          { aggregateType: 'user', aggregateId: userId, payload: { userId } },
          this.db,
        );
      }
      throw error;
    } finally {
      if (!wrongCode) await this.rateLimiter.release(policy, userId);
    }
  }

  /** The verified password's hash; the same limit on wrong ones as changing the password. */
  private async checkPassword(userId: string, password: string): Promise<string> {
    const policy = RATE_LIMITS.passwordChangeFailuresPerUser;
    await this.rateLimiter.consume(policy, userId);
    let wrongPassword = false;
    try {
      const [account] = await this.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (account === undefined || !(await verifyPassword(account.passwordHash, password))) {
        wrongPassword = true;
        throw incorrectCurrentPassword();
      }
      return account.passwordHash;
    } finally {
      if (!wrongPassword) await this.rateLimiter.release(policy, userId);
    }
  }

  /** Uses up a code of the active second factor, or throws: a wrong one, or there is none. */
  private async useCode(
    userId: string,
    typed: string,
    tx: Transaction,
    accept: { readonly recoveryCodes: boolean },
  ): Promise<{ readonly factorId: string; readonly usedRecoveryCode: boolean }> {
    const factor = await this.lockFactor(userId, tx);
    if (factor === undefined || factor.secretSealed === null) throw secondFactorOff();
    const code = normalizeCode(typed);
    const secret = this.openIfPossible(userId, factor.secretSealed);
    // Recovery codes do not need the secret, so they still work without its key (#477 V7).
    if (secret === undefined && APP_CODE.test(code)) {
      throw unreadableSecret();
    }
    const step = secret && matchingStep(secret, code, new Date(), factor.lastUsedStep);
    if (secret !== undefined && step !== undefined) {
      await tx
        .update(secondFactors)
        // Sealed again, so a new SECOND_FACTOR_KEY takes over as people sign in.
        .set({ lastUsedStep: step, secretSealed: this.seal(userId, secret) })
        .where(eq(secondFactors.id, factor.id));
      return { factorId: factor.id, usedRecoveryCode: false };
    }
    if (accept.recoveryCodes) {
      const used = await tx
        .update(secondFactorRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(secondFactorRecoveryCodes.secondFactorId, factor.id),
            eq(secondFactorRecoveryCodes.codeHash, hashRecoveryCode(code)),
            isNull(secondFactorRecoveryCodes.usedAt),
          ),
        )
        .returning({ id: secondFactorRecoveryCodes.id });
      if (used.length > 0) return { factorId: factor.id, usedRecoveryCode: true };
    }
    throw incorrectCode();
  }

  /** FOR SHARE: a password or role change waits, then ends the session made here (#91). */
  private async lockUser(
    userId: string,
    tx: Transaction,
  ): Promise<{ readonly user: User; readonly passwordHash: string }> {
    const [current] = await tx
      .select({ user: USER_COLUMNS, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .for('share');
    if (current === undefined) throw sessionEnded();
    return current;
  }

  private async lockFactor(userId: string, tx: Transaction) {
    const [factor] = await tx
      .select()
      .from(secondFactors)
      .where(eq(secondFactors.userId, userId))
      .for('update');
    return factor;
  }

  /** The guard saw this session before the lock; a reset or a role change may have ended it. */
  private async requireLiveSession(auth: RequestAuth, tx: Transaction): Promise<void> {
    if (!(await this.sessions.isLive(auth.sessionId, tx))) throw sessionEnded();
  }

  private async newSession(
    user: User,
    { userAgent }: SecondFactorRequest,
    tx: Transaction,
  ): Promise<Session> {
    const created = await this.sessions.create(
      { userId: user.id, role: user.role, userAgent, secondFactorPassed: true },
      tx,
    );
    return { token: created.token, expiresAt: created.expiresAt.toISOString(), user };
  }

  private async replaceRecoveryCodes(factorId: string, tx: Transaction): Promise<string[]> {
    const codes = newRecoveryCodes();
    await tx
      .delete(secondFactorRecoveryCodes)
      .where(eq(secondFactorRecoveryCodes.secondFactorId, factorId));
    await tx
      .insert(secondFactorRecoveryCodes)
      .values(
        codes.map((code) => ({ secondFactorId: factorId, codeHash: hashRecoveryCode(code) })),
      );
    return codes;
  }

  private seal(userId: string, secret: Buffer): string {
    return this.sealer.seal(secret.toString('base64url'), secretContext(userId));
  }

  private open(userId: string, sealed: string): Buffer {
    const secret = this.openIfPossible(userId, sealed);
    if (secret === undefined) throw unreadableSecret();
    return secret;
  }

  private openIfPossible(userId: string, sealed: string): Buffer | undefined {
    const secret = this.sealer.open(sealed, secretContext(userId));
    return secret === undefined ? undefined : Buffer.from(secret, 'base64url');
  }
}

/** The key was replaced and SECOND_FACTOR_KEY_PREVIOUS does not hold the old one: our fault, 500. */
function unreadableSecret(): Error {
  return new Error('A second factor secret cannot be opened');
}

/** Customers have none, and replacing one needs a session that passed the current one. */
function requireStaffPastSecondFactor({ user, secondFactor }: RequestAuth): void {
  if (user.role === 'customer') {
    throw new ProblemException(HttpStatus.FORBIDDEN, {
      code: 'forbidden',
      detail: 'Only staff accounts have a second factor.',
    });
  }
  if (secondFactor === 'required') throw secondFactorRequired();
}
