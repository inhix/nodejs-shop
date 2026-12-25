import type { PickupPoint } from '@shop/contracts';

/** Who collects the parcel: the text fields, as in the contract's `ChangeDeliveryRequest`. */
export const RECIPIENT_FIELDS = ['lastName', 'firstName', 'paternalName', 'phone'] as const;

export type RecipientField = (typeof RECIPIENT_FIELDS)[number];

/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = [
  'validation_error',
  'shipment_exists',
  'delivery_not_changeable',
  'pickup_point_unavailable',
  'cod_not_available_at_locker',
  'order_too_valuable_for_locker',
  'forbidden',
  'unavailable',
] as const;

export type DeliveryRefusal = (typeof REFUSALS)[number] | 'generic';

export function deliveryRefusalOf(code: string): DeliveryRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last change came to: message keys, translated by the form. */
export interface DeliveryState {
  /** `unchanged`: nothing differed, so nothing was sent. */
  readonly result?: 'done' | 'unchanged' | DeliveryRefusal;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: Readonly<Record<RecipientField, string>>;
}

/** Pickup points found in one city. */
export interface FoundCity {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly points: readonly Pick<PickupPoint, 'id' | 'name'>[];
  /** There are more points than shown: staff should give the number. */
  readonly more: boolean;
}

/** `null`: the search failed. */
export type FoundPoints = readonly FoundCity[] | null;
