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

export type ChangedRecipient = Readonly<Partial<Record<RecipientField, string>>>;

/** The fields that differ from what the form was filled with (`…Was`). */
export function changedRecipient(form: FormData): ChangedRecipient {
  const changed = RECIPIENT_FIELDS.map((name) => [name, textOf(form, name)] as const).filter(
    ([name, value]) => value !== textOf(form, `${name}Was`),
  );
  return Object.fromEntries(changed);
}

export function textOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

/** What the last change came to: message keys, translated by the form. */
export interface DeliveryState {
  /** `unchanged`: nothing differed, so nothing was sent. */
  readonly result?: 'done' | 'unchanged' | DeliveryRefusal;
  /**
   * What staff changed, to refill the form after a refusal. The other fields show what is saved now,
   * or the next save would undo a colleague's correction (#577).
   */
  readonly typed?: ChangedRecipient;
}
