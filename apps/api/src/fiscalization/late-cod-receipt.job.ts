import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { CodReceiptsService } from './cod-receipts.service.js';

/**
 * Every 6 hours: COD receipts the provider issued after `fiscalization.record_cod_receipt` gave up
 * (#423 M12). That job's alert already told staff, so nothing is reported here.
 */
@Injectable()
export class LateCodReceiptJob implements JobHandler<Record<string, never>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.record_late_cod_receipts';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '20 */6 * * *', tz: 'Europe/Kyiv' };

  constructor(@Inject(CodReceiptsService) private readonly cod: CodReceiptsService) {}

  async handle(): Promise<void> {
    await this.cod.recordLate();
  }
}
