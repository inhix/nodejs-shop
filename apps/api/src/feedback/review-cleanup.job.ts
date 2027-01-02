import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { productReviews } from './feedback.schema.js';
import { ReviewPhotoFiles } from './review-photo-files.js';
import { deleteReviews } from './reviews.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long staff can still change their mind about a refused review; the privacy policy says it too. */
export const REFUSED_REVIEW_RETENTION_DAYS = 90;

/** Reviews deleted per transaction. */
const BATCH = 200;

/** Deletes reviews refused long ago, and photo files no review uses, once a day. Idempotent. */
@Injectable()
export class ReviewCleanupJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'feedback.clean_up_reviews';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(ReviewCleanupJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ReviewPhotoFiles) private readonly files: ReviewPhotoFiles,
  ) {}

  async handle(): Promise<void> {
    await this.run(new Date());
  }

  /** As of `at`; tests pass a later time instead of waiting. */
  async run(at: Date): Promise<void> {
    let refused = 0;
    for (;;) {
      const deleted = await this.deleteRefused(at);
      refused += deleted;
      if (deleted < BATCH) break;
    }
    const files = await this.files.sweep(at);
    if (refused + files.deleted + files.failed > 0) {
      this.logger.log({ refused, files }, 'Cleaned up after reviews');
    }
  }

  private deleteRefused(at: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      const old = await tx
        .select({ id: productReviews.id })
        .from(productReviews)
        .where(
          and(
            eq(productReviews.status, 'refused'),
            lt(
              productReviews.moderatedAt,
              sql`${at}::timestamptz - make_interval(days => ${REFUSED_REVIEW_RETENTION_DAYS}::int)`,
            ),
          ),
        )
        .limit(BATCH)
        .for('update', { skipLocked: true });
      await deleteReviews(
        old.map(({ id }) => id),
        this.files,
        tx,
      );
      return old.length;
    });
  }
}
