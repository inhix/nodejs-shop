import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';

/**
 * Closes the Checkbox shift every night at 23:45 Kyiv time (ADR 0021, #261): Checkbox builds the
 * Z-report. Its docs recommend closing from our side rather than relying on the cabinet's
 * automatic close. 6 attempts: a register not ready yet (an unfinished receipt) is tried again.
 */
@Injectable()
export class CloseShiftJob implements JobHandler<Record<string, never>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.close_shift';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '45 23 * * *', tz: 'Europe/Kyiv' };
  readonly attempts = 6;

  constructor(@Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService) {}

  async handle(): Promise<void> {
    await this.receipts.closeShift();
  }
}
