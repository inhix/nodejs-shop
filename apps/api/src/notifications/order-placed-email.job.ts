import { Inject, Injectable } from '@nestjs/common';

import { orderPlaced } from '../orders/orders.events.js';
import type { OrderEventPayload } from '../orders/orders.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { OrderEmails } from './order-emails.service.js';
import { renderOrderPlaced } from './templates/order-placed.js';

/** The order confirmation (ADR 0023, #263), on `order.placed`; a guest's with the order link. */
@Injectable()
export class OrderPlacedEmailJob implements JobHandler<EventEnvelope<OrderEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_placed';
  readonly consumes = orderPlaced;
  readonly schema = envelopeSchema(orderPlaced);

  constructor(@Inject(OrderEmails) private readonly emails: OrderEmails) {}

  async handle(data: EventEnvelope<OrderEventPayload>): Promise<void> {
    await this.emails.send(data.eventId, data.payload.orderId, 'order_placed', renderOrderPlaced);
  }
}
