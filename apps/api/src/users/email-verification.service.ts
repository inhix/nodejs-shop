import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken, newSecretToken } from '../platform/secret-token.js';
import { userVerificationRequested } from './users.events.js';
import { users } from './users.schema.js';

/** A link works for a day (#236 decision 11). */
export const VERIFICATION_LINK_MS = 24 * 60 * 60 * 1000;

/** What the verification email needs: the fresh token and who to write to. */
export interface VerificationToIssue {
  readonly token: string;
  readonly email: string;
  readonly locale: Locale;
}

/**
 * Email verification (#267, #236 decision 11). Only the SHA-256 of a token is stored, one live
 * token per user, valid 24 hours; a new one replaces the old. The token is made when the email
 * is sent, never when it is requested, so it is never kept in the outbox.
 */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** Asks for a verification email, in the caller's transaction (registration, a resend). */
  async request(userId: string, tx: Transaction): Promise<void> {
    await this.outbox.write(
      userVerificationRequested,
      { aggregateType: 'user', aggregateId: userId, payload: { userId } },
      tx,
    );
  }

  /** A signed-in customer asks again (rate limited by the caller). */
  async resend(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ verifiedAt: users.emailVerifiedAt })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (user?.verifiedAt != null) {
        throw new ProblemException(HttpStatus.CONFLICT, {
          code: 'email_already_verified',
          detail: 'This email is already verified.',
        });
      }
      await this.request(userId, tx);
    });
  }

  /** Who still has to verify: the address and language to write in; undefined when no one. */
  async pendingVerification(
    userId: string,
  ): Promise<{ readonly email: string; readonly locale: Locale } | undefined> {
    const [user] = await this.db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(unverified(userId));
    return user;
  }

  /**
   * A new token for the email being sent, replacing any earlier one; undefined when there is
   * nothing to verify (already verified, or no such user).
   */
  async issueToken(userId: string): Promise<VerificationToIssue | undefined> {
    const token = newSecretToken();
    const [user] = await this.db
      .update(users)
      .set({
        emailVerificationTokenHash: hashSecretToken(token),
        emailVerificationExpiresAt: sql`now() + ${VERIFICATION_LINK_MS} * interval '1 millisecond'`,
      })
      .where(unverified(userId))
      .returning({ email: users.email, locale: users.locale });
    return user === undefined ? undefined : { token, ...user };
  }

  /**
   * Marks the signed-in user's email verified for their own valid, unexpired token, and uses the
   * token up. The token is found by its SHA-256, so comparing it leaks nothing about the token.
   *
   * Only their own account (#476 U1): anyone can sign up with somebody else's address. The link
   * proves who reads the mailbox, the session who knows the password; without both, the owner of
   * the address would confirm a stranger's account, which then sees the owner's guest orders.
   *
   * A dead token in an account already verified is no error (#476 U9): people open the link twice,
   * and what they came for is true.
   */
  async verify(userId: string, token: string): Promise<void> {
    const live = and(
      eq(users.emailVerificationTokenHash, hashSecretToken(token)),
      gt(users.emailVerificationExpiresAt, sql`now()`),
    );
    const [user] = await this.db
      .update(users)
      .set({
        emailVerifiedAt: sql`now()`,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      })
      .where(and(eq(users.id, userId), live))
      .returning({ id: users.id });
    if (user === undefined) {
      const [other] = await this.db.select({ id: users.id }).from(users).where(live).limit(1);
      if (other !== undefined) {
        throw new ProblemException(HttpStatus.FORBIDDEN, {
          code: 'verification_for_other_account',
          detail: 'This link confirms the email of another account. Sign in to that account.',
        });
      }
      const [verified] = await this.db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, userId), isNotNull(users.emailVerifiedAt)));
      if (verified !== undefined) return;
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'invalid_verification_token',
        detail: 'This verification link is invalid or has expired. Ask for a new one.',
      });
    }
    this.logger.log({ userId: user.id }, 'Email verified');
  }
}

/** An account whose email is still to be confirmed. A deleted one has no email (#597). */
function unverified(userId: string) {
  return and(eq(users.id, userId), isNull(users.emailVerifiedAt), isNull(users.deletedAt));
}
