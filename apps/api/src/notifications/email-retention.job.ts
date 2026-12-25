import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { EmailService } from './email.service.js';

/** Rows deleted per statement, so no single delete holds locks for long. */
export const EMAIL_RETENTION_BATCH = 1_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes the records of emails older than 90 days, once a day (#476 U10): their hash can be
 * matched to a known address, and the privacy policy names this period. Idempotent.
 */
@Injectable()
export class EmailRetentionJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'notifications.delete_old_emails';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(EmailRetentionJob.name);

  constructor(@Inject(EmailService) private readonly emails: EmailService) {}

  async handle(): Promise<void> {
    let total = 0;
    for (;;) {
      const deleted = await this.emails.deleteOld(EMAIL_RETENTION_BATCH);
      total += deleted;
      if (deleted < EMAIL_RETENTION_BATCH) break;
    }
    if (total > 0) this.logger.log({ deleted: total }, 'Deleted old email records');
  }
}
