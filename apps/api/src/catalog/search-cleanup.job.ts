import { Inject, Injectable, Logger } from '@nestjs/common';
import { lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { searchCounts } from './catalog.schema.js';
import { TODAY } from './popular-searches.service.js';

/** ADR 0035: counts are kept this long; only the last 30 days are used. */
export const SEARCH_COUNT_DAYS = 90;

/** Rows deleted per statement, so no single delete holds locks for long. */
export const SEARCH_CLEANUP_BATCH = 1_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes search counts older than 90 days, once a day. Idempotent. */
@Injectable()
export class SearchCleanupJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.delete_old_searches';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(SearchCleanupJob.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async handle(): Promise<void> {
    let total = 0;
    for (;;) {
      const old = this.db
        .select({
          day: searchCounts.day,
          locale: searchCounts.locale,
          query: searchCounts.query,
        })
        .from(searchCounts)
        .where(lt(searchCounts.day, sql`${TODAY} - ${SEARCH_COUNT_DAYS}::int`))
        .limit(SEARCH_CLEANUP_BATCH);
      const deleted = await this.db
        .delete(searchCounts)
        .where(
          sql`(${searchCounts.day}, ${searchCounts.locale}, ${searchCounts.query}) IN (${old})`,
        )
        .returning({ day: searchCounts.day });
      total += deleted.length;
      if (deleted.length < SEARCH_CLEANUP_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted old search counts');
  }
}
