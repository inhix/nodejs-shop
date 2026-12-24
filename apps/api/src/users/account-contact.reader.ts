import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { users } from './users.schema.js';

export interface AccountContact {
  readonly email: string;
  readonly firstName: string;
  readonly locale: Locale;
}

/** Whom an email about an account goes to, read as it is sent: events carry only the user ID. */
@Injectable()
export class AccountContactReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** `undefined` when the account is gone. */
  async contactOf(userId: string): Promise<AccountContact | undefined> {
    const [contact] = await this.db
      .select({ email: users.email, firstName: users.firstName, locale: users.locale })
      .from(users)
      .where(eq(users.id, userId));
    return contact;
  }
}
