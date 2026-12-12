import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { OrdersService } from './orders.service.js';

/** Orders cleared per statement, so no single update holds locks for long. */
export const SEALED_TOKEN_CLEANUP_BATCH = 500;

/** A repeated checkout comes within seconds; a day is a wide margin (#198 Q5). */
export const SEALED_TOKEN_KEPT_MS = 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

/**
 * Clears the sealed copy of guest order tokens once their order is a day old, every hour
 * (#198 L12). Only a repeated checkout uses the copy, and that comes within seconds; kept
 * longer, a database leak together with the key would open every guest order. Idempotent.
 */
@Injectable()
export class SealedTokenCleanupJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'orders.clear_sealed_tokens';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: HOUR_MS };

  private readonly logger = new Logger(SealedTokenCleanupJob.name);

  constructor(@Inject(OrdersService) private readonly orders: OrdersService) {}

  async handle(): Promise<void> {
    const placedBefore = new Date(Date.now() - SEALED_TOKEN_KEPT_MS);
    let total = 0;
    for (;;) {
      const cleared = await this.orders.clearSealedTokens(placedBefore, SEALED_TOKEN_CLEANUP_BATCH);
      total += cleared;
      if (cleared < SEALED_TOKEN_CLEANUP_BATCH) break;
    }
    if (total > 0) this.logger.log({ cleared: total }, 'Cleared sealed guest order tokens');
  }
}
