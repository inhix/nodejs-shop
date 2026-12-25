import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { OrdersService } from './orders.service.js';

/**
 * The consumer return period (#236 decision 15, ADR 0011): 14 whole days after the day of delivery,
 * by the calendar in Kyiv (#472 T19).
 */
export const RETURN_PERIOD_DAYS = 14;

/**
 * Completes orders whose return period has ended (#253, ADR 0011): `delivered` → `completed`
 * after 14 days, every night. A catch-up: a missed night is done the next. Idempotent.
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
    const completed = await this.orders.completeDelivered(at, RETURN_PERIOD_DAYS);
    if (completed > 0) this.logger.log({ completed }, 'Completed orders past their return period');
    return completed;
  }
}
