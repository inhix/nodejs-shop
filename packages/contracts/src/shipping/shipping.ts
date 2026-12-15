import { z } from 'zod';

import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { queryInteger } from '../common/query.js';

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

/** Opening hours by English weekday, as the carrier gives them, e.g. `{ "Monday": "08:00-21:00" }`. */
export const weeklyScheduleSchema = z.record(z.string(), z.string()).meta({ id: 'WeeklySchedule' });

/** The most cities one search returns: a picker shows the top matches, not pages (#243). */
export const MAX_CITY_RESULTS = 20;

/**
 * `GET /store/delivery/cities` (#243): cities whose name starts with `q`, case and apostrophe
 * style ignored. Only cities with a pickup point; the ones with most points first, so "ки" shows
 * Київ before Київець.
 */
export const storeCitySearchQuerySchema = z.strictObject({
  q: z.string().trim().min(2).max(100),
  limit: queryInteger(z.int().min(1).max(MAX_CITY_RESULTS).default(10)),
});

export type StoreCitySearchQuery = z.infer<typeof storeCitySearchQuerySchema>;

export const deliveryCitySchema = z
  .object({
    id: z.uuid(),
    /** Ukrainian, as the carrier writes it, with district and region when the name repeats. */
    name: z.string(),
    region: z.string(),
  })
  .meta({ id: 'DeliveryCity' });

export type DeliveryCity = z.infer<typeof deliveryCitySchema>;

/** Not paginated, by design (#243, decision 1; docs/api-conventions.md, "Lists"). */
export const deliveryCityListSchema = z
  .object({ items: z.array(deliveryCitySchema) })
  .meta({ id: 'DeliveryCityList' });

export type DeliveryCityList = z.infer<typeof deliveryCityListSchema>;

/**
 * `GET /store/delivery/points` (#243): the active pickup points of a city, by number.
 * `q` matches the number's start or the start of any word of the address.
 */
export const storePickupPointListQuerySchema = paginationQuerySchema.extend({
  cityId: z.uuid(),
  q: z.string().trim().min(1).max(100).optional(),
  kind: pickupPointKindSchema.optional(),
  /** `true`: only points that take cash-on-delivery parcels (branches, ADR 0020). */
  cod: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .meta({ enum: ['true', 'false'] })
    .optional(),
});

export type StorePickupPointListQuery = z.infer<typeof storePickupPointListQuerySchema>;

export const pickupPointSchema = z
  .object({
    id: z.uuid(),
    kind: pickupPointKindSchema,
    /** The number customers see: "Відділення №1" has number `1`. */
    number: z.string(),
    /** The carrier's full description, Ukrainian. */
    name: z.string(),
    shortAddress: z.string(),
    postalCode: z.string().nullable(),
    /** The heaviest parcel it takes, in kilograms; null when the carrier gives none. */
    maxWeightKg: z.int().nullable(),
    schedule: weeklyScheduleSchema.nullable(),
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
  })
  .meta({ id: 'PickupPoint' });

export type PickupPoint = z.infer<typeof pickupPointSchema>;

export const pickupPointListSchema = paginatedSchema(pickupPointSchema).meta({
  id: 'PickupPointList',
});

export type PickupPointList = z.infer<typeof pickupPointListSchema>;

/**
 * Where an order goes, as it was when the order was placed (#245): copied from the pickup point
 * like prices are copied to order lines, so a renamed or closed branch never changes the order.
 */
export const deliverySnapshotSchema = z
  .object({
    carrier: carrierSchema,
    kind: pickupPointKindSchema,
    number: z.string(),
    /** The carrier's full description, Ukrainian, e.g. "Відділення №1: вул. Пирогівський шлях, 135". */
    name: z.string(),
    shortAddress: z.string(),
    city: z.string(),
    region: z.string(),
  })
  .meta({ id: 'DeliverySnapshot' });

export type DeliverySnapshot = z.infer<typeof deliverySnapshotSchema>;
