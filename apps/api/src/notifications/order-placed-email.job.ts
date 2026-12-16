import { Inject, Injectable } from '@nestjs/common';

import { orderPlaced } from '../orders/orders.events.js';
import type { OrderEventPayload } from '../orders/orders.events.js';
import { OrdersService } from '../orders/orders.service.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { EmailService } from './email.service.js';
import { renderOrderPlaced } from './templates/order-placed.js';

/** Injection token: opens the sealed guest order tokens (the API's `ORDER_TOKEN_KEY`). */
export const GUEST_TOKEN_OPENER = Symbol('GUEST_TOKEN_OPENER');

/**
 * The order confirmation (ADR 0023, #263), on `order.placed`. A guest's email carries the order
 * link with their token in the URL fragment, which browsers never send to a server (#236 C3); the
 * token is opened here from the sealed copy kept a day after checkout and never logged.
 */
@Injectable()
export class OrderPlacedEmailJob implements JobHandler<EventEnvelope<OrderEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_placed';
  readonly consumes = orderPlaced;
  readonly schema = envelopeSchema(orderPlaced);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(GUEST_TOKEN_OPENER) private readonly sealer: TokenSealer,
  ) {}

  async handle(data: EventEnvelope<OrderEventPayload>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const found = await this.orders.orderForEmail(data.payload.orderId);
    if (found === undefined) throw new Error(`No order ${data.payload.orderId}`);
    const token =
      found.sealedToken === null
        ? undefined
        : this.sealer.open(found.sealedToken.sealed, found.sealedToken.context);
    const base = `${storefront}/orders/${found.order.id}`;
    const orderUrl = token === undefined ? base : `${base}#token=${encodeURIComponent(token)}`;
    await this.emails.sendOnce({
      dedupKey: `${data.eventId}.order_placed`,
      template: 'order_placed',
      locale: found.locale,
      to: found.email,
      render: () =>
        renderOrderPlaced({
          order: found.order,
          locale: found.locale,
          firstName: found.firstName,
          orderUrl,
          guestWithoutToken: found.guest && token === undefined,
        }),
    });
  }
}
