/**
 * Event types written to the outbox that no job consumes yet (#185 J1, ADR 0018). The relay
 * marks such an event published and retention deletes it after 7 days, so it is lost to a
 * consumer added later. That is safe only while nothing runs in production: ADR 0018 requires an
 * event's consumers to ship before its producer runs there, and the launch checklist (#184)
 * requires this list to be empty.
 *
 * `outbox-consumers.spec.ts` keeps it honest: every event type is either consumed by a job or
 * listed here, and nothing here has a consumer. Remove a type in the PR that adds its consumer.
 */
export const EVENTS_WITHOUT_CONSUMER: ReadonlySet<string> = new Set([
  'order.placed',
  'order.confirmed',
  'order.paid',
  'order.fulfilling',
  'order.shipped',
  'order.delivered',
  'order.completed',
  'order.cancelled',
  'order.returned',
  'order.refunded',
  'payment.succeeded',
  'payment.expired',
  'payment.excess',
  // Parcel tracking (#253): emails (4j) consume them.
  'shipment.accepted',
  'shipment.arrived',
  'shipment.delivered',
  'shipment.returning',
  'shipment.returned',
  'shipment.lost',
  // Refunds (#255): the return receipt (4i) consumes it.
  'refund.succeeded',
]);
