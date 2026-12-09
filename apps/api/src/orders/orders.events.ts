import { ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import type { OrderStatus } from '@shop/contracts';
import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';
import type { OutboxEvent } from '../platform/outbox/outbox-event.js';

/**
 * The orders module's domain events (#165, decision 3): `order.placed` when an order is
 * created, then one per status it reaches, named after it (`order.paid`, `order.cancelled`).
 * Consumers subscribe only to what they need. The payload holds IDs and facts, never personal
 * data (#157): consumers read the order through `OrdersService`.
 */
const payloadSchema = z
  .object({
    orderId: z.uuid(),
    status: z.enum(ORDER_STATUSES),
    /** `null` for `order.placed`. */
    previousStatus: z.enum(ORDER_STATUSES).nullable(),
    paymentMethod: z.enum(PAYMENT_METHODS),
  })
  .strict();

export type OrderEventPayload = z.infer<typeof payloadSchema>;

export type OrderOutboxEvent = OutboxEvent<OrderEventPayload>;

export const orderPlaced = defineEvent('order.placed', payloadSchema);

/**
 * The event written when an order reaches each status. `pending_payment` is only ever a
 * starting status (`order.placed` covers it), so it has none.
 */
export const ORDER_STATUS_EVENTS: Readonly<
  Record<Exclude<OrderStatus, 'pending_payment'>, OrderOutboxEvent>
> = {
  confirmed: defineEvent('order.confirmed', payloadSchema),
  paid: defineEvent('order.paid', payloadSchema),
  fulfilling: defineEvent('order.fulfilling', payloadSchema),
  shipped: defineEvent('order.shipped', payloadSchema),
  delivered: defineEvent('order.delivered', payloadSchema),
  completed: defineEvent('order.completed', payloadSchema),
  cancelled: defineEvent('order.cancelled', payloadSchema),
  returned: defineEvent('order.returned', payloadSchema),
  refund_pending: defineEvent('order.refund_pending', payloadSchema),
  refunded: defineEvent('order.refunded', payloadSchema),
};
