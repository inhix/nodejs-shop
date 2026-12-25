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
  // This app's own: the API answered with a waybill that was there already (#477 V14).
  'parcel_ignored',
  'carrier_unavailable',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

/**
 * A heavier parcel is asked about first: 800 typed as grams would be a freight waybill of 800 kg.
 * Our own number, far above a parcel of fabric; Nova Poshta takes more.
 */
export const HEAVY_KG = 30;

/** Whether the API answered with a parcel staff did not type: a colleague's waybill was first. */
export function isOtherParcel(
  shipment: Readonly<Record<ParcelField, number>>,
  sent: Readonly<Record<ParcelField, number>>,
): boolean {
  return PARCEL_FIELDS.some((name) => shipment[name] !== sent[name]);
}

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
  /** The weight looks like grams: nothing was sent until staff confirm it (#477 V20). */
  readonly heavy?: boolean;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: Readonly<Record<ParcelField, string>>;
}
