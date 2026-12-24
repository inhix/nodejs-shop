import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { RefundsService } from './refunds.service.js';

/**
 * Hourly catch-up (#255, decision 2): refunds for `refund_pending` orders that have none (they
 * reached it before refunds existed, or an event was missed), and card refunds left `pending`.
 * Refused refunds are asked for again once a day, those of excess payments too (#424).
 */
@Injectable()
export class RefundMissingJob implements JobHandler<Record<string, never>> {
  readonly queue = 'payments';
  readonly name = 'payments.refund_missing';
  readonly schedule = { everyMs: 60 * 60 * 1000 };
  readonly schema = z.object({}).strict();

  constructor(@Inject(RefundsService) private readonly refunds: RefundsService) {}

  async handle(): Promise<void> {
    await this.refunds.requestMissing();
  }
}
