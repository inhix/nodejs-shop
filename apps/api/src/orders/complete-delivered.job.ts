import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { OrdersService } from './orders.service.js';

/** The consumer return period (#236 decision 15, ADR 0011): 14 days after delivery. */
export const RETURN_PERIOD_DAYS = 14;

/**
 * Completes orders whose return period has ended (#253, ADR 0011): `delivered` → `completed`
 * 14 days after delivery, every night. A catch-up: a missed night is done the next. Idempotent.
 */
@Injectable()
export class CompleteDeliveredJob implements JobHandler<Record<string, never>> {
  readonly queue = 'orders';
  readonly name = 'orders.complete_delivered';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '0 4 * * *', tz: 'Europe/Kyiv' };

  private readonly logger = new Logger(CompleteDeliveredJob.name);

  constructor(@Inject(OrdersService) private readonly orders: OrdersService) {}

  async handle(): Promise<void> {
    await this.complete(new Date());
  }

  /** As of `at`; tests pass a later time instead of waiting two weeks. Returns how many. */
  async complete(at: Date): Promise<number> {
    const cutoff = new Date(at.getTime() - RETURN_PERIOD_DAYS * 24 * 60 * 60 * 1000);
    const completed = await this.orders.completeDeliveredBefore(cutoff);
    if (completed > 0) this.logger.log({ completed }, 'Completed orders past their return period');
    return completed;
  }
}
