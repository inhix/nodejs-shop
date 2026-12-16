import type { ShipmentStatus } from '@shop/contracts';

/**
 * Nova Poshta's tracking codes (docs/vendor/nova-poshta/api.md, "Status codes") as shipment
 * statuses (#253, decision 1). Codes the table does not list are `unknown`: the shipment keeps
 * its status, and the job logs them.
 */
const OUTBOUND: ReadonlyMap<string, ShipmentStatus> = new Map([
  ['1', 'created'], // created by the sender, not handed in yet
  ['2', 'cancelled'], // deleted (outside the shop: its own deletes cancel the shipment first)
  ['4', 'in_transit'],
  ['41', 'in_transit'],
  ['5', 'in_transit'],
  ['6', 'in_transit'],
  ['12', 'in_transit'], // Nova Poshta is packing it
  ['15', 'in_transit'],
  ['101', 'in_transit'],
  ['104', 'in_transit'], // address changed
  ['107', 'in_transit'], // moved from a pickup point to its main branch
  ['111', 'in_transit'], // failed courier attempt
  ['112', 'in_transit'], // delivery date moved by the recipient
  ['7', 'arrived'],
  ['8', 'arrived'], // loaded into the locker
  ['9', 'delivered'],
  ['10', 'delivered'],
  ['11', 'delivered'],
  ['106', 'delivered'], // received, return delivery created
  ['102', 'returning'], // refused, the sender ordered the return
  ['103', 'returning'], // refused
  ['105', 'returning'], // storage ended
  ['124', 'lost'], // destroyed in an enemy attack
]);

/** The return waybill, back with the shop once received (decision 3). */
const RECEIVED = new Set(['9', '10', '11']);

export type TrackedStatus = ShipmentStatus | 'unknown';

/** The shipment status a code means, for the parcel's way to the customer. */
export function outboundStatus(code: string): TrackedStatus {
  return OUTBOUND.get(code) ?? 'unknown';
}

/** The shipment status a code on the return waybill means: returned once received. */
export function returnStatus(code: string): TrackedStatus {
  return RECEIVED.has(code) ? 'returned' : 'returning';
}

/** Statuses tracking still checks. */
export const TRACKED_STATUSES = ['created', 'in_transit', 'arrived', 'returning'] as const;

/** Statuses after the carrier took the parcel: the order is `shipped` or later. */
export const ACCEPTED_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  'in_transit',
  'arrived',
  'delivered',
  'returning',
  'returned',
]);
