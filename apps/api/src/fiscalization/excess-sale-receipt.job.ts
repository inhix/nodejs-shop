import { Inject, Injectable } from '@nestjs/common';

import { paymentExcess } from '../payments/payments.events.js';
import type { PaymentEventPayload } from '../payments/payments.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { FiscalReceiptsService } from './fiscal-receipts.service.js';

/**
 * The sale receipt for an excess payment: paid twice, or paid after the order was cancelled
 * (ADR 0019). The accountant (#301): it gets a sale receipt, and its refund then a return
 * receipt, which waits for this one. Same retries and queue as `SaleReceiptJob`.
 */
@Injectable()
export class ExcessSaleReceiptJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.issue_excess_sale_receipt';
  readonly consumes = paymentExcess;
  readonly schema = envelopeSchema(paymentExcess);
  readonly attempts = 12;

  constructor(@Inject(FiscalReceiptsService) private readonly receipts: FiscalReceiptsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.receipts.issueSale(data.payload.paymentId);
  }
}
