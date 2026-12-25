import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { MissingReceiptsService } from './missing-receipts.service.js';

/**
 * Hourly: receipts whose own jobs gave up or never ran, for 3 days (#472 T3). Says nothing to
 * staff: `ReportMissingReceiptsJob` does, once a day.
 */
@Injectable()
export class IssueMissingReceiptsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.issue_missing_receipts';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '5 * * * *', tz: 'Europe/Kyiv' };

  constructor(@Inject(MissingReceiptsService) private readonly missing: MissingReceiptsService) {}

  async handle(): Promise<void> {
    await this.missing.issueMissing();
  }
}
