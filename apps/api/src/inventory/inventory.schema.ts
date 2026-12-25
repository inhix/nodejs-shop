import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { check, index, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { productVariants } from '../catalog/catalog.schema.js';
import { id, nonNegative, oneOf, positive, timestamps, version } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';

/**
 * Inventory tables (docs/architecture.md, "Inventory, cart and checkout"), owned by the
 * inventory module. Stock lives here, not on product variants, so checkout can lock and change
 * it without writing catalog tables.
 *
 * `reserved` equals the sum of active reservations for the variant. No CHECK can see other
 * rows, so the reservation service keeps them in step in one transaction, with the
 * `stock_levels` row locked `FOR UPDATE` (Phase 3). `reserved <= on_hand` below is the last line
 * of defence: even if two checkouts race for the last unit, Postgres lets only one through.
 */

export const RESERVATION_STATUSES = ['active', 'consumed', 'released'] as const;

export const stockLevels = pgTable(
  'stock_levels',
  {
    variantId: uuid()
      .primaryKey()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    onHand: integer().notNull().default(0),
    reserved: integer().notNull().default(0),
    /**
     * One higher after every change, so a staff count notices changes that cancel out (#484 W1).
     * Drizzle adds it to every `update()`, like `updatedAt`: no write in the app can forget it.
     * Raw SQL and data migrations must raise it themselves.
     */
    version: version().$onUpdate((): SQL => sql`${stockLevels.version} + 1`),
    ...timestamps(),
  },
  (table) => [
    nonNegative('stock_levels_on_hand_non_negative', table.onHand),
    nonNegative('stock_levels_reserved_non_negative', table.reserved),
    positive('stock_levels_version_positive', table.version),
    check('stock_levels_reserved_within_on_hand', sql`${table.reserved} <= ${table.onHand}`),
  ],
);

export const inventoryReservations = pgTable(
  'inventory_reservations',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    /** Points at the stock row, so only a stocked variant can be reserved. */
    variantId: uuid()
      .notNull()
      .references(() => stockLevels.variantId, { onDelete: 'restrict' }),
    quantity: integer().notNull(),
    status: text({ enum: RESERVATION_STATUSES }).notNull().default('active'),
    ...timestamps(),
  },
  (table) => [
    // Also serves as the index on order_id (leading column).
    unique('inventory_reservations_order_variant_unique').on(table.orderId, table.variantId),
    index('inventory_reservations_variant_id_idx').on(table.variantId),
    check('inventory_reservations_quantity_positive', sql`${table.quantity} > 0`),
    oneOf('inventory_reservations_status_valid', table.status, RESERVATION_STATUSES),
  ],
);
