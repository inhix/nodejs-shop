import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { BackInStockService } from './back-in-stock.service.js';

/** People per transaction, so none holds its locks for long. */
export const BACK_IN_STOCK_BATCH = 500;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Repeats `next` until it takes less than a full batch; the total. */
async function allBatches(next: (limit: number) => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const taken = await next(BACK_IN_STOCK_BATCH);
    total += taken;
    if (taken < BACK_IN_STOCK_BATCH) return total;
  }
}

/**
 * Finds the waited-for variants that are back (#751, ADR 0055), every two minutes. It looks at
 * the stock instead of listening for changes: a variant also comes back when its product goes on
 * sale again, and what counts is that it is still there ten minutes later.
 */
@Injectable()
export class BackInStockJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.find_back_in_stock';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: 2 * MINUTE_MS };

  private readonly logger = new Logger(BackInStockJob.name);

  constructor(@Inject(BackInStockService) private readonly requests: BackInStockService) {}

  async handle(): Promise<void> {
    await this.requests.updateAvailability();
    const people = await allBatches((limit) => this.requests.notifyNext(limit));
    if (people > 0) this.logger.log({ people }, 'Telling people their variant is back');
  }
}

/** Deletes requests nobody could be told about for six months, once a day (#751). Idempotent. */
@Injectable()
export class BackInStockRetentionJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.delete_old_back_in_stock';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(BackInStockRetentionJob.name);

  constructor(@Inject(BackInStockService) private readonly requests: BackInStockService) {}

  async handle(): Promise<void> {
    const deleted = await allBatches((limit) => this.requests.deleteOld(limit));
    if (deleted > 0) this.logger.log({ deleted }, 'Deleted old back-in-stock requests');
  }
}
