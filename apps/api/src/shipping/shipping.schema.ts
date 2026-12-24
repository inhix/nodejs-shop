import {
  CARRIERS,
  PICKUP_POINT_KINDS,
  SHIPMENT_STATUSES,
  SHIPMENT_STATUSES_WITH_WAYBILL,
} from '@shop/contracts';
import type { Carrier, PickupPointKind, ShipmentStatus } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { id, nonNegative, oneOf, positive, sqlList, timestamps } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { users } from '../users/users.schema.js';

/** Opening hours by English weekday, as the carrier gives them, e.g. `{ "Monday": "08:00-21:00" }`. */
export type WeeklySchedule = Readonly<Record<string, string>>;

/**
 * The carrier's cities: a local copy, refreshed nightly by `shipping.sync_directory` (ADR 0020).
 * Checkout reads it instead of the live API (CLAUDE.md). Rows are never deleted: orders and
 * shipments refer to them.
 */
export const deliveryCities = pgTable(
  'delivery_cities',
  {
    id: id(),
    carrier: text().$type<Carrier>().notNull(),
    /** The carrier's ID for the city (Nova Poshta `Ref`). */
    providerRef: text().notNull(),
    /** Ukrainian, as the carrier writes it; there is no English name (ADR 0020). */
    name: text().notNull(),
    region: text().notNull(),
    /** `name`, lower-cased with apostrophes unified, for prefix search (`search-key.ts`). */
    searchKey: text().notNull(),
    /** True while the city has at least one active pickup point (#241, decision 9). */
    isActive: boolean().notNull().default(false),
    /** Set by every sync that sees the city. */
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('delivery_cities_carrier_provider_ref_unique').on(table.carrier, table.providerRef),
    oneOf('delivery_cities_carrier_valid', table.carrier, CARRIERS),
    // The storefront's prefix search (#243): LIKE 'x%' needs text_pattern_ops under a
    // non-C collation; only active cities are ever searched.
    index('delivery_cities_search_key_idx')
      .using('btree', table.searchKey.op('text_pattern_ops'))
      .where(sql`${table.isActive}`),
  ],
);

/**
 * Branches and lockers. Points the shop does not offer (another carrier's lockers, lockers for
 * one building's residents, closed points) are kept with no `kind` and `is_active = false`, so
 * the sync can tell them apart from points that disappeared (ADR 0020).
 */
export const pickupPoints = pgTable(
  'pickup_points',
  {
    id: id(),
    // Same module: a city is never deleted, so its points never dangle.
    cityId: uuid()
      .notNull()
      .references(() => deliveryCities.id, { onDelete: 'restrict' }),
    carrier: text().$type<Carrier>().notNull(),
    /** The carrier's ID for the point (Nova Poshta `Ref`); the waybill uses it. */
    providerRef: text().notNull(),
    /** Null for a point type the shop does not offer. */
    kind: text().$type<PickupPointKind>(),
    /** The number customers see, e.g. `1` for "Відділення №1". */
    number: text().notNull(),
    /** The carrier's full description, Ukrainian, e.g. "Відділення №1: вул. Пирогівський шлях, 135". */
    name: text().notNull(),
    shortAddress: text().notNull(),
    /** Number and address, lower-cased with apostrophes unified (`search-key.ts`). */
    searchKey: text().notNull(),
    postalCode: text(),
    latitude: doublePrecision(),
    longitude: doublePrecision(),
    /** The heaviest parcel the point takes, in kilograms; null when the carrier gives none. */
    maxWeightKg: integer(),
    schedule: jsonb().$type<WeeklySchedule>(),
    /** The carrier's raw type, category and status, kept to audit the offered rule (#241, decision 4). */
    providerType: text().notNull(),
    providerCategory: text().notNull(),
    providerStatus: text().notNull(),
    isActive: boolean().notNull().default(false),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('pickup_points_carrier_provider_ref_unique').on(table.carrier, table.providerRef),
    oneOf('pickup_points_carrier_valid', table.carrier, CARRIERS),
    oneOf('pickup_points_kind_valid', table.kind, PICKUP_POINT_KINDS),
    check('pickup_points_active_has_kind', sql`NOT ${table.isActive} OR ${table.kind} IS NOT NULL`),
    positive('pickup_points_max_weight_kg_positive', table.maxWeightKg),
    index('pickup_points_city_id_idx').on(table.cityId),
    // A city's active points in the storefront's order (#243): number length, number, ID, which
    // is numeric order for digit-only numbers. Also counts a city's points for city search.
    index('pickup_points_active_city_number_idx')
      .on(table.cityId, sql`length(${table.number})`, table.number, table.id)
      .where(sql`${table.isActive}`),
  ],
);

/**
 * A waybill for an order (#249, ADR 0020). Created by staff from the admin panel: Nova Poshta is
 * called directly, and the `shipping.create_waybill` job retries while it is unreachable. Whoever
 * calls Nova Poshta first claims the row (`creating` until `claimed_until`), so the request and
 * the job never create two waybills at once. A `failed` row stays as a record; staff request a
 * new one. A `needs_check` row (Nova Poshta may have created the waybill, ADR 0020) blocks a new
 * request until staff have checked the cabinet and deleted it.
 */
export const shipments = pgTable(
  'shipments',
  {
    id: id(),
    // Another module's table: orders are never deleted.
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    pickupPointId: uuid()
      .notNull()
      .references(() => pickupPoints.id, { onDelete: 'restrict' }),
    carrier: text().$type<Carrier>().notNull(),
    status: text().$type<ShipmentStatus>().notNull().default('queued'),
    /** Who claimed it for a Nova Poshta call, until when; a stale claim may be taken over. */
    claimedUntil: timestamp({ withTimezone: true }),
    /**
     * Set just before Nova Poshta is asked for the waybill, cleared when it surely made none. An
     * expired claim with it set may have left a waybill there, so it is never taken over (#427 O1).
     */
    waybillCallAt: timestamp({ withTimezone: true }),
    /** The recipient from `Counterparty.save`, kept so a retry does not create another. */
    recipientRef: text(),
    recipientContactRef: text(),
    waybillRef: text(),
    /** ТТН/ЕН, e.g. `20600000002545`. */
    waybillNumber: text(),
    /** Nova Poshta's charge, kopiykas, paid by the customer at pickup. */
    deliveryCostAmount: integer(),
    estimatedDeliveryDate: date({ mode: 'string' }),
    weightGrams: integer().notNull(),
    lengthCm: integer().notNull(),
    widthCm: integer().notNull(),
    heightCm: integer().notNull(),
    /** The order total sent as declared value, kopiykas. */
    declaredValueAmount: integer().notNull(),
    /** COD orders: payment control, kopiykas; null for card orders. */
    codAmount: integer(),
    /** Nova Poshta's error codes when it refused the waybill. */
    errorCodes: jsonb().$type<string[]>().notNull().default([]),
    requestedBy: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** The waybill the parcel travels back on after a refusal (`LastCreatedOnTheBasisNumber`). */
    returnWaybillNumber: text(),
    /** Nova Poshta's last status code and text, as tracking saw them (#253). */
    carrierStatusCode: text(),
    carrierStatus: text(),
    lastTrackedAt: timestamp({ withTimezone: true }),
    /** Set when tracking gave up on an unfinished parcel (60 days); staff take over. */
    trackingStoppedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // The tracking job: unfinished parcels, the longest unchecked first (#253).
    index('shipments_tracking_idx')
      .on(table.lastTrackedAt)
      .where(
        sql`${table.status} IN ('created', 'in_transit', 'arrived', 'returning') AND ${table.trackingStoppedAt} IS NULL`,
      ),
    unique('shipments_waybill_number_unique').on(table.carrier, table.waybillNumber),
    // One live shipment per order; failed and cancelled ones stay as records.
    uniqueIndex('shipments_one_live_per_order')
      .on(table.orderId)
      .where(sql`${table.status} NOT IN ('failed', 'cancelled')`),
    index('shipments_order_id_idx').on(table.orderId),
    index('shipments_pickup_point_id_idx').on(table.pickupPointId),
    index('shipments_requested_by_idx').on(table.requestedBy),
    oneOf('shipments_carrier_valid', table.carrier, CARRIERS),
    oneOf('shipments_status_valid', table.status, SHIPMENT_STATUSES),
    // From `created` on, a shipment has its waybill; a cancelled one may (deleted) or not (it was
    // still queued). Before that it has none (#251, #253).
    check(
      'shipments_created_has_waybill',
      sql`${table.status} IN ('queued', 'creating', 'needs_check', 'failed', 'cancelled') OR ${table.waybillNumber} IS NOT NULL`,
    ),
    check(
      'shipments_waybill_only_when_created',
      sql`${table.waybillNumber} IS NULL OR ${table.status} IN (${sqlList(SHIPMENT_STATUSES_WITH_WAYBILL)})`,
    ),
    check(
      'shipments_claim_while_creating',
      sql`(${table.status} = 'creating') = (${table.claimedUntil} IS NOT NULL)`,
    ),
    positive('shipments_weight_grams_positive', table.weightGrams),
    positive('shipments_length_cm_positive', table.lengthCm),
    positive('shipments_width_cm_positive', table.widthCm),
    positive('shipments_height_cm_positive', table.heightCm),
    nonNegative('shipments_declared_value_amount_non_negative', table.declaredValueAmount),
    positive('shipments_cod_amount_positive', table.codAmount),
    check('shipments_error_codes_array', sql`jsonb_typeof(${table.errorCodes}) = 'array'`),
  ],
);
