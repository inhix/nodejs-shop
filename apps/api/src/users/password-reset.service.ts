import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken, newSecretToken } from '../platform/secret-token.js';
import { unusablePasswordHash } from './password.js';
import { userPasswordResetRequested } from './users.events.js';
import { users } from './users.schema.js';

/** A reset link works for an hour (OWASP Forgot Password Cheat Sheet). */
export const RESET_LINK_MS = 60 * 60 * 1000;

/** What the reset email needs: the fresh token and who to write to. */
export interface PasswordResetToIssue {
  readonly token: string;
  readonly email: string;
  /** `null` while the address is unconfirmed: the name may be a stranger's text (#476 U4). */
  readonly confirmedName: string | null;
  readonly locale: Locale;
}

export function invalidPasswordResetToken(): ProblemException {
  return new ProblemException(HttpStatus.BAD_REQUEST, {
    code: 'invalid_password_reset_token',
    detail: 'This password reset link is invalid or has expired. Ask for a new one.',
  });
}

/**
 * Password reset tokens, the way email verification keeps its own (#267): only the SHA-256 is
 * stored, one live token per user, and a new one replaces the old. The token is made when the
 * email is sent, never when it is requested, so it is never kept in the outbox.
 */
@Injectable()
export class PasswordResetService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The account with this email, if any (to ask for its email). */
  async findUserId(email: string): Promise<string | undefined> {
    const [user] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return user?.id;
  }

  /** Asks for a reset email for an existing user; the worker sends it after commit. */
  async request(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.outbox.write(
        userPasswordResetRequested,
        { aggregateType: 'user', aggregateId: userId, payload: { userId } },
        tx,
      );
    });
  }

  /**
   * Ends the password of someone whose second factor is removed, and has them emailed a link to set
   * a new one (#575): until they set up a new phone, the old password alone would open the account.
   */
  async endPassword(userId: string, tx: Transaction): Promise<void> {
    const passwordHash = await unusablePasswordHash();
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
    await this.outbox.write(
      userPasswordResetRequested,
      {
        aggregateType: 'user',
        aggregateId: userId,
        payload: { userId, reason: 'second_factor_reset' },
      },
      tx,
    );
  }

  /** Where the reset email goes and in which language; undefined when the user is gone. */
  async recipient(
    userId: string,
  ): Promise<{ readonly email: string; readonly locale: Locale } | undefined> {
    const [user] = await this.db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(existing(userId));
    return user;
  }

  /** A new token for the email being sent, replacing any earlier one; undefined for no user. */
  async issueToken(userId: string): Promise<PasswordResetToIssue | undefined> {
    const token = newSecretToken();
    const [user] = await this.db
      .update(users)
      .set({
        passwordResetTokenHash: hashSecretToken(token),
        passwordResetExpiresAt: sql`now() + ${RESET_LINK_MS} * interval '1 millisecond'`,
      })
      .where(existing(userId))
      .returning({
        email: users.email,
        firstName: users.firstName,
        verifiedAt: users.emailVerifiedAt,
        locale: users.locale,
      });
    if (user === undefined) return undefined;
    const { email, firstName, verifiedAt, locale } = user;
    return { token, email, confirmedName: verifiedAt === null ? null : firstName, locale };
  }

  /** Whether the token is live now: checked before the slow work (HIBP, Argon2) is done. */
  async isLive(token: string): Promise<boolean> {
    const [user] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(liveToken(token))
      .limit(1);
    return user !== undefined;
  }

  /**
   * Sets the new password hash and uses the token up, in the caller's transaction. The link was
   * emailed, so using it also verifies the email (#476 U1): this is how the owner of an address
   * takes back an account somebody else signed up with; the caller ends every session. The user,
   * or undefined when the token is no longer live (used or expired meanwhile). The token is
   * found by its SHA-256, so comparing it leaks nothing about the token itself.
   */
  async consume(
    token: string,
    passwordHash: string,
    tx: Transaction,
  ): Promise<{ readonly id: string; readonly email: string } | undefined> {
    const [user] = await tx
      .update(users)
      .set({
        passwordHash,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      })
      .where(liveToken(token))
      .returning({ id: users.id, email: users.email });
    return user;
  }
}

function liveToken(token: string) {
  return and(
    eq(users.passwordResetTokenHash, hashSecretToken(token)),
    gt(users.passwordResetExpiresAt, sql`now()`),
  );
}

/** A deleted account has no email to write to and no password to set (#597). */
function existing(userId: string) {
  return and(eq(users.id, userId), isNull(users.deletedAt));
}
