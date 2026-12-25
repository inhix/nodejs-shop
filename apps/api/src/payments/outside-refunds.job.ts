import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { PaymentsService } from './payments.service.js';

/**
 * Finds refunds made in a provider's cabinet whose webhook was lost (#472 T8). Hourly, at half
 * past: away from the queue's other hourly work and the payout check.
 */
@Injectable()
export class OutsideRefundsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'payments';
  readonly name = 'payments.find_outside_refunds';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '30 * * * *', tz: 'Europe/Kyiv' };

  private readonly logger = new Logger(OutsideRefundsJob.name);

  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  async handle(): Promise<void> {
    const summary = await this.payments.findOutsideRefunds(new Date());
    this.logger.log(summary, 'Looked for refunds made outside the shop');
  }
}
