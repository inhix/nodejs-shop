import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { users } from './users.schema.js';

/** Which account an email belongs to, for other modules' own rules. Never tell a customer. */
@Injectable()
export class AccountIdReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** `email` trimmed and lower-cased, as the contracts parse it. Its email may be unconfirmed. */
  async idByEmail(email: string, tx?: Transaction): Promise<string | undefined> {
    const [account] = await (tx ?? this.db)
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    return account?.id;
  }
}
