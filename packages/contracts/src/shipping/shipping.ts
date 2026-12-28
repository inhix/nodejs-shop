import { z } from 'zod';

import { uuidInputSchema } from '../common/ids.js';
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

/**
 * `GET /me/last-delivery` (#753): where the customer's last order goes, to offer it at the next
 * checkout. `null` without an order, and when the point or its city is closed now.
 */
export const lastDeliverySchema = z
  .object({ last: z.object({ city: deliveryCitySchema, point: pickupPointSchema }).nullable() })
  .meta({ id: 'LastDelivery' });

export type LastDelivery = z.infer<typeof lastDeliverySchema>;

export const pickupPointListSchema = paginatedSchema(pickupPointSchema).meta({
  id: 'PickupPointList',
});

export type PickupPointList = z.infer<typeof pickupPointListSchema>;

/**
 * Where an order goes, as it was when the order was placed (#245): copied from the pickup point
 * like prices are copied to order lines, so a renamed or closed branch never changes the order. Only
 * staff change it, by choosing another point before a waybill exists (#470 S5).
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

/**
 * Where a waybill stands (#249): queued while Nova Poshta is unreachable or the job runs;
 * `needs_check` when Nova Poshta may have created it without us learning the number (a timeout),
 * so staff look in the Nova Poshta cabinet before anything is tried again; `cancelled` once
 * deleted (#251); then the parcel's way, from tracking (#253): `in_transit`,
 * `arrived` (at the branch or in the locker), `delivered` (collected), `returning` (refused or
 * not collected, on its way back), `returned` (back with the shop), `lost`.
 */
export const SHIPMENT_STATUSES = [
  'queued',
  'creating',
  'needs_check',
  'created',
  'failed',
  'cancelled',
  'in_transit',
  'arrived',
  'delivered',
  'returning',
  'returned',
  'lost',
] as const;

/** Statuses whose shipment has a waybill number at Nova Poshta. */
export const SHIPMENT_STATUSES_WITH_WAYBILL = [
  'created',
  'cancelled',
  'in_transit',
  'arrived',
  'delivered',
  'returning',
  'returned',
  'lost',
] as const satisfies readonly (typeof SHIPMENT_STATUSES)[number][];

/**
 * A waybill still not made this long after it was asked for is no longer "in a moment" (#477 V24):
 * its first job has given up by then (about 21 minutes), and the shop tries on for a day (#470 S1).
 */
export const WAYBILL_DELAYED_MINUTES = 30;

export const shipmentStatusSchema = z.enum(SHIPMENT_STATUSES).meta({ id: 'ShipmentStatus' });

export type ShipmentStatus = z.infer<typeof shipmentStatusSchema>;

/**
 * `POST /admin/orders/{id}/shipment` (#249): the packed parcel, measured by staff. Nova Poshta's
 * locker limits (40 × 60 × 30 cm, 20 kg) are checked for orders going to a locker.
 */
export const createShipmentRequestSchema = z
  .strictObject({
    /** Kilograms, at least 0.1 (Nova Poshta's minimum). */
    weightKg: z.number().min(0.1).max(1000).multipleOf(0.001),
    lengthCm: z.int().min(1).max(300),
    widthCm: z.int().min(1).max(300),
    heightCm: z.int().min(1).max(300),
  })
  .meta({ id: 'CreateShipmentRequest' });

export type CreateShipmentRequest = z.infer<typeof createShipmentRequestSchema>;

export const adminShipmentSchema = z
  .object({
    id: z.uuid(),
    carrier: carrierSchema,
    status: shipmentStatusSchema,
    /** The waybill number (ТТН/ЕН) once created, e.g. `20600000002545`. */
    waybillNumber: z.string().nullable(),
    /** Nova Poshta's delivery charge the customer pays at pickup; null until created. */
    deliveryCost: z.object({ amount: z.int(), currency: z.string() }).nullable(),
    /** Nova Poshta's estimate, `YYYY-MM-DD`. */
    estimatedDeliveryDate: z.iso.date().nullable(),
    weightKg: z.number(),
    lengthCm: z.int(),
    widthCm: z.int(),
    heightCm: z.int(),
    /** Nova Poshta's error codes when it refused the waybill (`failed`). */
    errorCodes: z.array(z.string()),
    /** The waybill the parcel travels back on after a refusal (#253). */
    returnWaybillNumber: z.string().nullable(),
    /** Nova Poshta's last status text, Ukrainian, e.g. "Прибув на відділення". */
    carrierStatus: z.string().nullable(),
    lastTrackedAt: z.iso.datetime({ offset: true }).nullable(),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'AdminShipment' });

export type AdminShipment = z.infer<typeof adminShipmentSchema>;

/**
 * `DELETE /admin/orders/{id}/shipment?shipmentId=…` (#477 V1): the shipment staff see and mean, so
 * an old page never deletes a colleague's newer waybill.
 */
export const cancelShipmentQuerySchema = z.strictObject({ shipmentId: uuidInputSchema });

export type CancelShipmentQuery = z.infer<typeof cancelShipmentQuerySchema>;

/** The most orders one bulk request takes (#251). */
export const MAX_BULK_SHIPMENTS = 50;

/**
 * `POST /admin/shipments/bulk` (#251): waybills for several packed orders, each with its own
 * parcel. They are queued and created by the worker, within Nova Poshta's rate limit.
 */
export const bulkShipmentRequestSchema = z
  .strictObject({
    shipments: z
      .array(createShipmentRequestSchema.extend({ orderId: z.uuid() }))
      .min(1)
      .max(MAX_BULK_SHIPMENTS)
      .refine(
        (entries) => new Set(entries.map((entry) => entry.orderId)).size === entries.length,
        'Each order once.',
      ),
  })
  .meta({ id: 'BulkShipmentRequest' });

export type BulkShipmentRequest = z.infer<typeof bulkShipmentRequestSchema>;

export const bulkShipmentResultSchema = z
  .object({
    orderId: z.uuid(),
    /** The order's live shipment (queued, or already there); null when refused. */
    shipment: adminShipmentSchema.nullable(),
    /** Why the order was refused, e.g. `order_not_ready_for_shipment`; null when queued. */
    error: z.object({ code: z.string(), detail: z.string() }).nullable(),
  })
  .meta({ id: 'BulkShipmentResult' });

export const bulkShipmentResponseSchema = z
  .object({ results: z.array(bulkShipmentResultSchema) })
  .meta({ id: 'BulkShipmentResponse' });

export type BulkShipmentResponse = z.infer<typeof bulkShipmentResponseSchema>;

/**
 * What Nova Poshta prints for a waybill (#440): labels six to an A4 sheet, labels of 100 × 100 mm
 * for a label printer, or the waybill itself on A4.
 */
export const WAYBILL_PRINT_FORMATS = ['labels_a4', 'labels_100x100', 'waybills'] as const;

export const waybillPrintFormatSchema = z
  .enum(WAYBILL_PRINT_FORMATS)
  .meta({ id: 'WaybillPrintFormat' });

export type WaybillPrintFormat = z.infer<typeof waybillPrintFormatSchema>;

/**
 * `GET /admin/shipments/print` (#440): one order (`?orderId=…`) or several (the parameter
 * repeated), in the order they should come out of the printer.
 */
export const printWaybillsQuerySchema = z.strictObject({
  format: waybillPrintFormatSchema,
  orderId: z.preprocess(
    (value) => (typeof value === 'string' ? [value] : value),
    z
      .array(uuidInputSchema)
      .min(1)
      .max(MAX_BULK_SHIPMENTS)
      .transform((ids) => [...new Set(ids)]),
  ),
});

export type PrintWaybillsQuery = z.infer<typeof printWaybillsQuerySchema>;

/** The PDF to print: bytes, not JSON. */
export const waybillsPdfSchema = z
  .instanceof(Uint8Array)
  .meta({ override: { type: 'string', format: 'binary' } });
