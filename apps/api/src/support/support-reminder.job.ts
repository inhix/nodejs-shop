import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { SupportAlertsService } from './support-alerts.service.js';

/**
 * Looks every minute for requests nobody has taken (#820). Not in `housekeeping`, where a long
 * clean-up would hold it up. Idempotent: a request is reminded of once.
 */
@Injectable()
export class SupportReminderJob implements JobHandler<Record<string, never>> {
  readonly queue = 'notifications';
  readonly name = 'support.remind_waiting';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: 60 * 1000 };

  private readonly logger = new Logger(SupportReminderJob.name);

  constructor(@Inject(SupportAlertsService) private readonly alerts: SupportAlertsService) {}

  async handle(): Promise<void> {
    const requests = await this.alerts.remind(new Date());
    if (requests > 0) this.logger.log({ requests }, 'Requests to staff are still waiting');
  }
}
