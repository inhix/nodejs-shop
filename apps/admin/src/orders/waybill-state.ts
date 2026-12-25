/** The packed parcel's fields, as in the contract's `CreateShipmentRequest`. */
export const PARCEL_FIELDS = ['weightKg', 'lengthCm', 'widthCm', 'heightCm'] as const;

export type ParcelField = (typeof PARCEL_FIELDS)[number];

/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = [
  'carrier_refused',
  'parcel_too_large_for_locker',
  'order_too_valuable_for_locker',
  'order_not_ready_for_shipment',
  'order_without_pickup_point',
  'shipping_not_configured',
  'waybill_not_deletable',
  'shipment_busy',
  'waybill_unconfirmed',
  'shipment_changed',
  'carrier_unavailable',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type WaybillRefusal = (typeof REFUSALS)[number] | 'generic';

export function waybillRefusalOf(code: string): WaybillRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What asking for a waybill, or deleting one, came to when the API did not refuse. */
export type WaybillDone = 'created' | 'queued' | 'needs_check' | 'deleted';

/** What the last action came to: message keys, translated by the form. */
export interface WaybillState {
  readonly done?: WaybillDone;
  readonly refusal?: WaybillRefusal;
  /** Fields that make no sense; nothing was sent. */
  readonly invalid?: readonly ParcelField[];
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: Readonly<Record<ParcelField, string>>;
}
