import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { JobHandler } from '../platform/queue/job-handler.js';
import { PaymentsService } from './payments.service.js';
import { RefundsService } from './refunds.service.js';

const MINUTE_MS = 60 * 1000;

/**
 * Finds what webhooks did not tell us (ADR 0019, "Reconciliation"; #173): a lost success, a
 * monobank invoice that expired (monobank sends no webhook for that), a late payment on a
 * cancelled order. Idempotent: a repeated answer is a duplicate `payment_events` row and is
 * skipped. A provider outage only delays the next pass; the payment itself is never retried.
 */
@Injectable()
export class PaymentReconciliationJob implements JobHandler<Record<string, never>> {
  readonly queue = 'payments';
  readonly name = 'payments.reconcile';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: 5 * MINUTE_MS };

  private readonly logger = new Logger(PaymentReconciliationJob.name);

  constructor(
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(): Promise<void> {
    const summary = await this.payments.reconcileOpenAttempts(new Date());
    if (summary.checked + summary.failedChecks + summary.unconfirmed > 0 || summary.stopped) {
      // `stopped`: the pass ran out of time; the next one continues after it (#228, B2).
      this.logger.log(summary, 'Reconciled open payment attempts');
    }
    // Refunds the provider is still processing (#255, decision 4).
    const settled = await this.refunds.reconcile(new Date());
    if (settled > 0) this.logger.log({ settled }, 'Reconciled processing refunds');
  }
}
