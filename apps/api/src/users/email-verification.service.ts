import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken, newSecretToken } from '../platform/secret-token.js';
import { userVerificationRequested } from './users.events.js';
import { users } from './users.schema.js';

/** A link works for a day (#236 decision 11). */
const TOKEN_LIFETIME = sql`interval '24 hours'`;

/** What the verification email needs: the fresh token and who to write to. */
export interface VerificationToIssue {
  readonly token: string;
  readonly email: string;
  readonly firstName: string;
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
      .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)));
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
        emailVerificationExpiresAt: sql`now() + ${TOKEN_LIFETIME}`,
      })
      .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)))
      .returning({ email: users.email, firstName: users.firstName, locale: users.locale });
    return user === undefined ? undefined : { token, ...user };
  }

  /**
   * Marks the email verified for a valid, unexpired token, and uses the token up. The token is
   * found by its SHA-256, so comparing it leaks nothing about the token itself.
   */
  async verify(token: string): Promise<void> {
    const [user] = await this.db
      .update(users)
      .set({
        emailVerifiedAt: sql`now()`,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      })
      .where(
        and(
          eq(users.emailVerificationTokenHash, hashSecretToken(token)),
          gt(users.emailVerificationExpiresAt, sql`now()`),
        ),
      )
      .returning({ id: users.id });
    if (user === undefined) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'invalid_verification_token',
        detail: 'This verification link is invalid or has expired. Ask for a new one.',
      });
    }
    this.logger.log({ userId: user.id }, 'Email verified');
  }
}
