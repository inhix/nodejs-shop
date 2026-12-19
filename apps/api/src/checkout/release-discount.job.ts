import { Inject, Injectable } from '@nestjs/common';

import { ORDER_STATUS_EVENTS } from '../orders/orders.events.js';
import type { OrderEventPayload } from '../orders/orders.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { DiscountsService } from './discounts.service.js';

/**
 * Gives a discount code back when its order is cancelled (#293, #271 decision 3). Only unpaid
 * orders reach `cancelled` (a paid cancel goes to `refund_pending`, ADR 0011), so every
 * `order.cancelled` is "cancelled or expired before payment". Idempotent.
 */
@Injectable()
export class ReleaseDiscountJob implements JobHandler<EventEnvelope<OrderEventPayload>> {
  readonly queue = 'orders';
  readonly name = 'checkout.release_discount';
  readonly consumes = ORDER_STATUS_EVENTS.cancelled;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.cancelled);

  constructor(@Inject(DiscountsService) private readonly discounts: DiscountsService) {}

  async handle(data: EventEnvelope<OrderEventPayload>): Promise<void> {
    await this.discounts.release(data.payload.orderId);
  }
}
