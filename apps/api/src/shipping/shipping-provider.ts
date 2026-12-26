import type { Carrier, PickupPointKind, WaybillPrintFormat } from '@shop/contracts';

import type { WeeklySchedule } from './shipping.schema.js';

/**
 * What business code needs from a carrier (ADR 0020). `NovaPoshtaProvider` implements it; other
 * carriers can follow. Tracking joins the interface with 4g.
 */
export interface ShippingProvider {
  readonly carrier: Carrier;
  /** False until the shop's sender details are configured: the directory works without them. */
  readonly canCreateWaybills: boolean;
  /** One page of the carrier's cities, 1-based. */
  listCities(page: number): Promise<DirectoryPage<DirectoryCity>>;
  /** One page of the carrier's pickup points, 1-based. */
  listPoints(page: number): Promise<DirectoryPage<DirectoryPoint>>;
  /** Registers the recipient with the carrier (Nova Poshta `Counterparty.save`). */
  createRecipient(recipient: WaybillRecipient): Promise<CarrierRecipient>;
  /** Creates the waybill (Nova Poshta `InternetDocument.save`). */
  createWaybill(waybill: NewWaybill): Promise<CreatedWaybill>;
  /**
   * Deletes a waybill before the carrier processes it (Nova Poshta `InternetDocument.delete`).
   * Already deleted counts as done; a processed one is refused (not retryable).
   */
  deleteWaybill(ref: string): Promise<void>;
  /** The current status of up to 100 waybills (Nova Poshta `getStatusDocuments`). */
  track(numbers: readonly string[]): Promise<TrackedParcel[]>;
  /** The labels or the waybills of these parcels, in this order, as one PDF (#440). */
  printWaybills(numbers: readonly string[], format: WaybillPrintFormat): Promise<Buffer>;
}

export interface TrackedParcel {
  readonly number: string;
  /** The carrier's status code, e.g. `7`. */
  readonly statusCode: string;
  /** The carrier's status text, Ukrainian. */
  readonly status: string;
  /** A waybill made from this one (Nova Poshta `LastCreatedOnTheBasisNumber`): the return. */
  readonly basisNumber: string | null;
}

export interface WaybillRecipient {
  readonly lastName: string;
  readonly firstName: string;
  readonly paternalName: string | null;
  /** E.164. */
  readonly phone: string;
}

export interface CarrierRecipient {
  readonly recipientRef: string;
  readonly contactRef: string;
}

export interface NewWaybill {
  readonly recipient: CarrierRecipient;
  /** E.164. */
  readonly recipientPhone: string;
  readonly cityRef: string;
  readonly pointRef: string;
  /** A locker parcel carries its dimensions as a seat (docs/vendor/nova-poshta/api.md). */
  readonly toLocker: boolean;
  /** Shown on the waybill, e.g. "Замовлення №100001". */
  readonly description: string;
  /** Kopiykas; the carrier takes whole hryvnias, rounded up. */
  readonly declaredValue: number;
  /** COD: payment control, kopiykas. */
  readonly codAmount: number | null;
  readonly weightGrams: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  /** The day it is handed over, as the carrier's calendar date. */
  readonly sendDate: Date;
}

export interface CreatedWaybill {
  readonly ref: string;
  readonly number: string;
  /** Kopiykas. */
  readonly deliveryCost: number | null;
  /** `YYYY-MM-DD`. */
  readonly estimatedDeliveryDate: string | null;
}

export interface DirectoryPage<T> {
  readonly items: readonly T[];
  /** How many items all pages hold together, as the carrier reports it. */
  readonly total: number;
  /** Items the carrier returned that could not be read; logged, never stored. */
  readonly skipped: number;
  /** Their `providerRef`s, where at least that could be read. */
  readonly skippedRefs?: readonly string[];
}

export interface DirectoryCity {
  readonly providerRef: string;
  readonly name: string;
  readonly region: string;
}

export interface DirectoryPoint {
  readonly providerRef: string;
  /** The `providerRef` of its city. */
  readonly cityRef: string;
  /** Null for a point type the shop does not offer. */
  readonly kind: PickupPointKind | null;
  /** Whether customers may pick it (ADR 0020, "Which points customers can pick"). */
  readonly offered: boolean;
  readonly number: string;
  readonly name: string;
  readonly shortAddress: string;
  readonly postalCode: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly maxWeightKg: number | null;
  readonly schedule: WeeklySchedule | null;
  readonly providerType: string;
  readonly providerCategory: string;
  readonly providerStatus: string;
}

/**
 * The longest one provider method may take, retries and waits included: it settles (or throws a
 * retryable error) within this. The waybill claim is sized from it (ADR 0020).
 */
export const CARRIER_CALL_LIMIT_MS = 60_000;

/** Injection token for the carrier client; undefined when the carrier has no API key (dev, tests). */
export const SHIPPING_PROVIDER = Symbol('SHIPPING_PROVIDER');

export class ShippingProviderError extends Error {
  /**
   * True when the carrier did not answer or was overloaded (network error, timeout, 5xx, rate
   * limit after retries), so the same call may work later; false when it answered and refused.
   */
  readonly retryable: boolean;
  /** The carrier's error codes, to show staff why it refused. */
  readonly codes: readonly string[];
  /**
   * True when the request may have reached the carrier and been carried out without us reading
   * the answer (a timeout, a dropped connection, an unreadable answer). Calling again could then
   * do the work twice; false when the carrier surely did nothing (it refused, was never reached,
   * or answered 429/503).
   */
  readonly outcomeUnknown: boolean;

  constructor(
    readonly carrier: Carrier,
    message: string,
    options?: {
      cause?: unknown;
      retryable?: boolean;
      codes?: readonly string[];
      outcomeUnknown?: boolean;
    },
  ) {
    super(message, options);
    this.name = 'ShippingProviderError';
    this.retryable = options?.retryable ?? false;
    this.codes = options?.codes ?? [];
    this.outcomeUnknown = options?.outcomeUnknown ?? false;
  }
}
