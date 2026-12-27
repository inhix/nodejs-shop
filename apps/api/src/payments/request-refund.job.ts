import { Inject, Injectable } from '@nestjs/common';

import { ORDER_STATUS_EVENTS } from '../orders/orders.events.js';
import type { OrderEventPayload } from '../orders/orders.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { RefundsService } from './refunds.service.js';

/**
 * Creates the refund for an order that reached `refund_pending` (#255): cancelled after
 * payment, or a returned card parcel. Idempotent: one live refund per payment.
 */
@Injectable()
export class RequestRefundJob implements JobHandler<EventEnvelope<OrderEventPayload>> {
  readonly queue = 'payments';
  readonly name = 'payments.request_refund';
  readonly consumes = ORDER_STATUS_EVENTS.refund_pending;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.refund_pending);

  constructor(@Inject(RefundsService) private readonly refunds: RefundsService) {}

  async handle(data: EventEnvelope<OrderEventPayload>): Promise<void> {
    await this.refunds.requestForOrderEvent(data.payload.orderId);
  }
}
