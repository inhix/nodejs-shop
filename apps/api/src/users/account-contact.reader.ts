import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, eq, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { users } from './users.schema.js';

export interface AccountContact {
  readonly email: string;
  /**
   * How to greet them; `null` while the address is unconfirmed: anyone can sign up with somebody
   * else's address, and the name would carry their text to its owner (#476 U4).
   */
  readonly confirmedName: string | null;
  readonly locale: Locale;
}

/** Whom an email about an account goes to, read as it is sent: events carry only the user ID. */
@Injectable()
export class AccountContactReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** `undefined` when the account is gone or deleted (#597). */
  async contactOf(userId: string): Promise<AccountContact | undefined> {
    const [user] = await this.db
      .select({
        email: users.email,
        firstName: users.firstName,
        verifiedAt: users.emailVerifiedAt,
        locale: users.locale,
      })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)));
    if (user === undefined) return undefined;
    const { email, firstName, verifiedAt, locale } = user;
    return { email, confirmedName: verifiedAt === null ? null : firstName, locale };
  }
}
