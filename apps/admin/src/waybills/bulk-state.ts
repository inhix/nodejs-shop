import type { WaybillRefusal } from '../orders/waybill-state';

export const SIZE_FIELDS = ['lengthCm', 'widthCm', 'heightCm'] as const;

/**
 * The form's field names. `common` holds the sizes of every parcel without its own; an order's
 * own fields end with its ID.
 */
export const commonField = (size: (typeof SIZE_FIELDS)[number]) => `common.${size}`;
export const orderField = (name: 'weightKg' | (typeof SIZE_FIELDS)[number], orderId: string) =>
  `${name}.${orderId}`;
/** The order's number, sent along to name it in the result. */
export const numberField = (orderId: string) => `number.${orderId}`;

export interface BulkRefusal {
  readonly number: string;
  readonly reason: WaybillRefusal;
}

/** What the last try came to. */
export interface BulkState {
  /** Nothing was sent: no weight was filled in, or some fields make no sense. */
  readonly problem?: 'empty' | 'invalid' | WaybillRefusal;
  /** Names of the fields that make no sense. */
  readonly invalid?: readonly string[];
  /** Those of them that are weights which look like grams (#477 V20). */
  readonly heavy?: readonly string[];
  /** Orders whose waybills are being created, by number. */
  readonly queued?: readonly string[];
  readonly refused?: readonly BulkRefusal[];
  /** What was typed, by field name, to refill the form. */
  readonly typed?: Readonly<Record<string, string>>;
}
