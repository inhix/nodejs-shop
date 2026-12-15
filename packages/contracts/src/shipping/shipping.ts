import { z } from 'zod';

/**
 * Delivery (ADR 0020). The shop ships with Nova Poshta to a pickup point the customer chooses:
 * a branch or a parcel locker. Courier delivery to an address is out of scope (#236, decision 4).
 */

/** Carriers the shop ships with; more can follow behind `ShippingProvider` (ADR 0020). */
export const CARRIERS = ['nova_poshta'] as const;

export const carrierSchema = z.enum(CARRIERS).meta({ id: 'Carrier' });

export type Carrier = z.infer<typeof carrierSchema>;

/**
 * Where a customer can collect a parcel. COD orders go to branches only: Nova Poshta disables
 * payment control at its lockers (ADR 0020).
 */
export const PICKUP_POINT_KINDS = ['branch', 'locker'] as const;

export const pickupPointKindSchema = z.enum(PICKUP_POINT_KINDS).meta({ id: 'PickupPointKind' });

export type PickupPointKind = z.infer<typeof pickupPointKindSchema>;
