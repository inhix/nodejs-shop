import { z } from 'zod';

/**
 * Order statuses (docs/adr/0011-order-state-machine.md): the main flow in the order a
 * successful order passes through it, then the states used only when an order does not
 * complete. This is the one place the list is written; the state machine, the database
 * `CHECK` on `orders.status` and API responses all use it.
 */
export const ORDER_STATUSES = [
  'pending_payment',
  'confirmed',
  'paid',
  'fulfilling',
  'shipped',
  'delivered',
  'completed',
  'refund_pending',
  'cancelled',
  'refunded',
  'returned',
] as const;

export const orderStatusSchema = z.enum(ORDER_STATUSES).meta({
  id: 'OrderStatus',
  description: 'Lifecycle of the goods. Payment and refund status are tracked separately.',
});

export type OrderStatus = z.infer<typeof orderStatusSchema>;

/** Statuses an order never leaves. `completed` is the normal outcome. */
export const TERMINAL_ORDER_STATUSES = [
  'completed',
  'cancelled',
  'refunded',
  'returned',
] as const satisfies readonly OrderStatus[];

export const PAYMENT_METHODS = ['card', 'cod'] as const;

export const paymentMethodSchema = z.enum(PAYMENT_METHODS).meta({
  id: 'PaymentMethod',
  description: '`cod`: cash on delivery, paid to the carrier when the parcel is collected.',
});

export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/** Who changes an order's status (ADR 0011). Webhooks, scheduled jobs and other modules are `system`. */
export const ORDER_ACTORS = ['customer', 'staff', 'system'] as const;

export const orderActorSchema = z.enum(ORDER_ACTORS).meta({ id: 'OrderActor' });

export type OrderActor = z.infer<typeof orderActorSchema>;
