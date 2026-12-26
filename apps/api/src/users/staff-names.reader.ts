import { Inject, Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { users } from './users.schema.js';

/** Who a staff member is, for screens other modules build, e.g. an order's history (#420). */
@Injectable()
export class StaffNamesReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * "Прізвище Ім'я" by user ID; a former colleague's deleted account says so (#597). Unknown IDs
   * are left out; repeats cost nothing.
   */
  async namesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(
      rows.map((row) => [
        row.id,
        row.deletedAt === null ? `${row.lastName} ${row.firstName}` : 'Видалений працівник',
      ]),
    );
  }
}
