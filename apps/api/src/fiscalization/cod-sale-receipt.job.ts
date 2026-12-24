import { Inject, Injectable } from '@nestjs/common';

import { paymentSucceeded } from '../payments/payments.events.js';
import type { PaymentEventPayload } from '../payments/payments.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { CodReceiptsService } from './cod-receipts.service.js';

/**
 * Records the receipt the provider issued from a COD draft once the parcel is collected (#303).
 * The provider checks parcels on its own schedule, so 14 attempts: about 23 hours with the
 * default backoff; then the job-failure alert (money runbook), and `LateCodReceiptJob` goes on
 * looking for it.
 */
@Injectable()
export class CodSaleReceiptJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.record_cod_receipt';
  readonly consumes = paymentSucceeded;
  readonly schema = envelopeSchema(paymentSucceeded);
  readonly attempts = 14;

  constructor(@Inject(CodReceiptsService) private readonly cod: CodReceiptsService) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    await this.cod.recordCollected(data.payload.paymentId);
  }
}
