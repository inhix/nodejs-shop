import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { MissingReceiptsService } from './missing-receipts.service.js';

/**
 * Every morning: one alert with the orders whose receipt is still missing, and an end to those
 * tried for 3 days (#472 T3). A job of its own, so a late or repeated run still reports.
 */
@Injectable()
export class ReportMissingReceiptsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.report_missing_receipts';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '35 8 * * *', tz: 'Europe/Kyiv' };

  constructor(@Inject(MissingReceiptsService) private readonly missing: MissingReceiptsService) {}

  async handle(): Promise<void> {
    await this.missing.report();
  }
}
