import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { JobContext, JobHandler } from '../platform/queue/job-handler.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';

/** The sixth try comes 5 minutes after the first (10 s, doubled each time). */
const CLOSE_ANYWAY_FROM = 6;

/**
 * Closes the Checkbox shift every night at 23:45 Kyiv time (ADR 0021, #261): Checkbox builds the
 * Z-report. Its docs recommend closing from our side rather than relying on the cabinet's
 * automatic close. While a receipt is unfinished the job fails and comes back, so the queue can
 * issue it meanwhile (#472 T12); from try `CLOSE_ANYWAY_FROM` it closes the shift all the same.
 * 8 attempts, about 21 minutes: a register not ready yet is tried again.
 */
@Injectable()
export class CloseShiftJob implements JobHandler<Record<string, never>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.close_shift';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '45 23 * * *', tz: 'Europe/Kyiv' };
  readonly attempts = 8;

  constructor(@Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService) {}

  async handle(_data: Record<string, never>, { attempt }: JobContext): Promise<void> {
    await this.receipts.closeShift({ evenIfPending: attempt >= CLOSE_ANYWAY_FROM });
  }
}
