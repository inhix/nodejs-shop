import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../queue/job-handler.js';
import { OutboxService } from './outbox.service.js';

/** ADR 0018: published events are kept this long, for debugging, then deleted. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Rows deleted per statement, so no single delete holds locks for long. */
export const OUTBOX_RETENTION_BATCH = 1_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes outbox events published more than 7 days ago, once a day. Unpublished events are
 * never deleted: they are work still to do. Idempotent.
 */
@Injectable()
export class OutboxRetentionJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'outbox.delete_published';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(OutboxRetentionJob.name);

  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  async handle(): Promise<void> {
    const cutoff = new Date(Date.now() - OUTBOX_RETENTION_MS);
    let total = 0;
    for (;;) {
      const deleted = await this.outbox.deletePublishedBefore(cutoff, OUTBOX_RETENTION_BATCH);
      total += deleted;
      if (deleted < OUTBOX_RETENTION_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted published outbox events');
  }
}
