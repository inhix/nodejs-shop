import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { paymentSucceeded } from './payments.events.js';
import type { PaymentEventPayload } from './payments.events.js';
import { PaymentsService } from './payments.service.js';

/**
 * Once a payment has paid its order, removes the invoices of the order's other attempts, which
 * the webhook closed as `order_paid` without calling the provider (#198 L2, CLAUDE.md: no outside
 * call in a webhook handler). Idempotent: an invoice already gone is only logged.
 */
@Injectable()
export class PaymentLeftoverInvoicesJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'payments';
  readonly name = 'payments.remove_leftover_invoices';
  readonly consumes = paymentSucceeded;
  readonly schema = envelopeSchema(paymentSucceeded);

  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.payments.removeLeftoverInvoices(data.payload.orderId);
  }
}
