import { Inject, Injectable, Logger } from '@nestjs/common';
import { inArray, lte, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { carts } from './cart.schema.js';

/** Carts deleted per statement, so no single delete holds locks for long. */
export const CART_CLEANUP_BATCH = 1_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes guest carts past their expiry, with their lines, once a day (#159). Customers' carts
 * have no expiry and are never deleted. Idempotent. Talks to the table directly: the worker
 * does not load `CartService`, which needs the catalog and its image storage.
 */
@Injectable()
export class CartCleanupJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'carts.delete_expired';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(CartCleanupJob.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async handle(): Promise<void> {
    // The database's clock, as expiry was written and lookups compare (#182 H11).
    const now = sql`now()`;
    let total = 0;
    for (;;) {
      const deleted = await this.deleteExpired(now, CART_CLEANUP_BATCH);
      total += deleted;
      if (deleted < CART_CLEANUP_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted expired guest carts');
  }

  /** Deletes up to `limit` guest carts expired at `now`; their lines go with them (CASCADE). */
  async deleteExpired(now: SQL, limit: number): Promise<number> {
    const batch = this.db
      .select({ id: carts.id })
      .from(carts)
      .where(lte(carts.expiresAt, now))
      .limit(limit)
      .for('update', { skipLocked: true });
    const deleted = await this.db
      .delete(carts)
      .where(inArray(carts.id, batch))
      .returning({ id: carts.id });
    return deleted.length;
  }
}
