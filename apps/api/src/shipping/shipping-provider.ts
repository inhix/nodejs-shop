import type { Carrier, PickupPointKind } from '@shop/contracts';

import type { WeeklySchedule } from './shipping.schema.js';

/**
 * What business code needs from a carrier (ADR 0020). `NovaPoshtaProvider` implements it; other
 * carriers can follow. Waybills and tracking join the interface with the PRs that build them
 * (4f, 4g).
 */
export interface ShippingProvider {
  readonly carrier: Carrier;
  /** One page of the carrier's cities, 1-based. */
  listCities(page: number): Promise<DirectoryPage<DirectoryCity>>;
  /** One page of the carrier's pickup points, 1-based. */
  listPoints(page: number): Promise<DirectoryPage<DirectoryPoint>>;
}

export interface DirectoryPage<T> {
  readonly items: readonly T[];
  /** How many items all pages hold together, as the carrier reports it. */
  readonly total: number;
  /** Items the carrier returned that could not be read; logged, never stored. */
  readonly skipped: number;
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

/** Injection token for the carrier client; undefined when the carrier has no API key (dev, tests). */
export const SHIPPING_PROVIDER = Symbol('SHIPPING_PROVIDER');

export class ShippingProviderError extends Error {
  /**
   * True when the carrier did not answer or was overloaded (network error, timeout, 5xx, rate
   * limit after retries), so the same call may work later; false when it answered and refused.
   */
  readonly retryable: boolean;

  constructor(
    readonly carrier: Carrier,
    message: string,
    options?: { cause?: unknown; retryable?: boolean },
  ) {
    super(message, options);
    this.name = 'ShippingProviderError';
    this.retryable = options?.retryable ?? false;
  }
}
