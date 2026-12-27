import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { SupportMessagesService } from './support-messages.service.js';

/** Rows deleted per statement, so no single delete holds locks for long. */
export const SUPPORT_RETENTION_BATCH = 1_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes customers' messages older than 90 days, once a day (#695). Idempotent. */
@Injectable()
export class SupportRetentionJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'support.delete_old_messages';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(SupportRetentionJob.name);

  constructor(@Inject(SupportMessagesService) private readonly messages: SupportMessagesService) {}

  async handle(): Promise<void> {
    let total = 0;
    for (;;) {
      const deleted = await this.messages.deleteOld(SUPPORT_RETENTION_BATCH);
      total += deleted;
      if (deleted < SUPPORT_RETENTION_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted old support messages');
  }
}
