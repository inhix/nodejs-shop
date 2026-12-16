import { Inject, Injectable } from '@nestjs/common';

import { paymentSucceeded } from '../payments/payments.events.js';
import type { PaymentEventPayload } from '../payments/payments.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';

/**
 * Issues the Checkbox sale receipt for a card payment (ADR 0021, #259). Many attempts, about
 * 11 hours in all, because a receipt must eventually be issued; one job at a time, which keeps
 * the register under Checkbox's 2 receipts a second.
 */
@Injectable()
export class SaleReceiptJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.issue_sale_receipt';
  readonly consumes = paymentSucceeded;
  readonly schema = envelopeSchema(paymentSucceeded);
  readonly attempts = 12;

  constructor(@Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.receipts.issueSale(data.payload.paymentId);
  }
}
