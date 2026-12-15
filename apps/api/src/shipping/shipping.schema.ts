import { CARRIERS, PICKUP_POINT_KINDS } from '@shop/contracts';
import type { Carrier, PickupPointKind } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { id, oneOf, positive, timestamps } from '../database/columns.js';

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
