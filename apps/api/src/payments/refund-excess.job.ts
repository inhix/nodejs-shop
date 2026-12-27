import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { paymentExcess } from './payments.events.js';
import type { PaymentEventPayload } from './payments.events.js';
import { RefundsService } from './refunds.service.js';

/**
 * Returns money the order could not use (paid twice, or after it was cancelled; ADR 0019,
 * ADR 0022, #257): creates the refund, which `payments.refund` sends to the provider. The order
 * is not involved. Idempotent: one live refund per payment.
 */
@Injectable()
export class RefundExcessJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'payments';
  readonly name = 'payments.refund_excess';
  readonly consumes = paymentExcess;
  readonly schema = envelopeSchema(paymentExcess);

  constructor(@Inject(RefundsService) private readonly refunds: RefundsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.refunds.requestForExcessEvent(data.payload.paymentId);
  }
}
