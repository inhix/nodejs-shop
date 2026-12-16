import { Inject, Injectable } from '@nestjs/common';

import { refundSucceeded } from '../payments/payments.events.js';
import type { RefundEventPayload } from '../payments/payments.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';

/**
 * Issues the Checkbox return receipt for a refund (ADR 0021, #261), after the sale receipt it
 * returns. As many attempts as the sale receipt: a receipt must eventually be issued.
 */
@Injectable()
export class ReturnReceiptJob implements JobHandler<EventEnvelope<RefundEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.issue_return_receipt';
  readonly consumes = refundSucceeded;
  readonly schema = envelopeSchema(refundSucceeded);
  readonly attempts = 12;

  constructor(@Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService) {}

  async handle(data: EventEnvelope<RefundEventPayload>): Promise<void> {
    await this.receipts.issueReturn(data.payload.refundId);
  }
}
