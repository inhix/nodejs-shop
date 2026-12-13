import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { paymentFailed } from './payments.events.js';
import type { PaymentEventPayload } from './payments.events.js';
import { PaymentsService } from './payments.service.js';

/**
 * Removes a retired attempt's invoice at its provider (#228, V1): replaced by a newer attempt,
 * the order cancelled, switched to COD, or paid through another attempt (#198 L2). It consumes
 * the attempt's `payment.failed`, written in the transaction that retired it, so neither the
 * customer's request nor a webhook waits for the provider (CLAUDE.md). Idempotent; other
 * failures (a declined card, a provider outage) are skipped.
 */
@Injectable()
export class PaymentRetiredInvoiceJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'payments';
  readonly name = 'payments.remove_retired_invoice';
  readonly consumes = paymentFailed;
  readonly schema = envelopeSchema(paymentFailed);

  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.payments.removeRetiredInvoice(data.payload.paymentId);
  }
}
