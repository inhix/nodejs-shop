import { LOCALES, ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { productVariants } from '../catalog/catalog.schema.js';
import {
  currency,
  id,
  localizedText,
  localizedTextCheck,
  moneyAmount,
  nonNegative,
  oneOf,
  timestamps,
} from '../database/columns.js';
import { ACTORS, ORDER_EVENT_TYPES } from './order-state-machine.js';

/**
 * Orders tables (docs/architecture.md, "Orders and payments"), owned by the orders module.
 * `status` changes only through the state machine (ADR 0011); the CHECKs below are built from
 * the same lists, so the database and the code cannot disagree on which values exist.
 *
 * Added in later phases, with the tables they point to: `user_id` (users, Phase 2),
 * `pickup_point_id` and `delivery_snapshot` (shipping, Phase 4).
 *
 * Rules that span rows are kept by the service that writes them, in one transaction: the line
 * totals add up to `subtotal_amount`, and every status change writes `order_status_history`.
 */

/** The first history row of an order has no `from_status`; its event is the order being placed. */
export const ORDER_PLACED_EVENT = 'order_placed';

export const orders = pgTable(
  'orders',
  {
    id: id(),
    /** Shown to customers (№100001). Gaps after a rolled-back insert are normal. */
    number: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity({ startWith: 100_001 }),
    status: text({ enum: ORDER_STATUSES }).notNull(),
    /** When `status` last changed: the completion job finds orders delivered 14+ days ago. */
    statusChangedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    paymentMethod: text({ enum: PAYMENT_METHODS }).notNull(),
    customerEmail: text().notNull(),
    customerPhone: text().notNull(),
    customerName: text().notNull(),
    currency: currency(),
    subtotalAmount: moneyAmount(),
    discountAmount: moneyAmount().default(0),
    shippingAmount: moneyAmount().default(0),
    totalAmount: moneyAmount(),
    /** Card orders waiting for payment are cancelled by the expiry job after this. */
    paymentDueAt: timestamp({ withTimezone: true }),
    locale: text({ enum: LOCALES }).notNull().default('uk'),
    ...timestamps(),
  },
  (table) => [
    unique('orders_number_unique').on(table.number),
    oneOf('orders_status_valid', table.status, ORDER_STATUSES),
    oneOf('orders_payment_method_valid', table.paymentMethod, PAYMENT_METHODS),
    oneOf('orders_locale_valid', table.locale, LOCALES),
    nonNegative('orders_subtotal_amount_non_negative', table.subtotalAmount),
    nonNegative('orders_discount_amount_non_negative', table.discountAmount),
    nonNegative('orders_shipping_amount_non_negative', table.shippingAmount),
    nonNegative('orders_total_amount_non_negative', table.totalAmount),
    check(
      'orders_discount_within_subtotal',
      sql`${table.discountAmount} <= ${table.subtotalAmount}`,
    ),
    check(
      'orders_total_adds_up',
      sql`${table.totalAmount} = ${table.subtotalAmount} - ${table.discountAmount} + ${table.shippingAmount}`,
    ),
    check(
      'orders_payment_due_card_only',
      sql`${table.paymentMethod} = 'card' OR ${table.paymentDueAt} IS NULL`,
    ),
    check('orders_customer_phone_e164', sql`${table.customerPhone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check(
      'orders_customer_email_format',
      sql`${table.customerEmail} = lower(${table.customerEmail}) AND position('@' in ${table.customerEmail}) > 1`,
    ),
    check('orders_customer_name_present', sql`btrim(${table.customerName}) <> ''`),
    // Reservation expiry job: unpaid card orders past their due time.
    index('orders_payment_due_idx')
      .on(table.paymentDueAt)
      .where(sql`${table.status} = 'pending_payment'`),
    // Completion job: delivered orders whose return period has ended.
    index('orders_delivered_idx')
      .on(table.statusChangedAt)
      .where(sql`${table.status} = 'delivered'`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    variantId: uuid()
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    // Snapshots taken at purchase: catalog edits never change a past order.
    productName: localizedText().notNull(),
    sku: text().notNull(),
    unitPriceAmount: moneyAmount(),
    quantity: integer().notNull(),
    lineTotalAmount: moneyAmount(),
    ...timestamps(),
  },
  (table) => [
    // Also serves as the index on order_id (leading column).
    unique('order_items_order_variant_unique').on(table.orderId, table.variantId),
    index('order_items_variant_id_idx').on(table.variantId),
    check('order_items_quantity_positive', sql`${table.quantity} > 0`),
    nonNegative('order_items_unit_price_amount_non_negative', table.unitPriceAmount),
    check(
      'order_items_line_total_adds_up',
      sql`${table.lineTotalAmount} = ${table.unitPriceAmount} * ${table.quantity}`,
    ),
    localizedTextCheck('order_items_product_name_localized', table.productName),
  ],
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    fromStatus: text({ enum: ORDER_STATUSES }),
    toStatus: text({ enum: ORDER_STATUSES }).notNull(),
    event: text().notNull(),
    actorType: text({ enum: ACTORS }).notNull(),
    /** The user who acted, when a person did; foreign key added with users (Phase 2). */
    actorId: uuid(),
    ...timestamps(),
  },
  (table) => [
    index('order_status_history_order_id_created_at_idx').on(table.orderId, table.createdAt),
    oneOf('order_status_history_from_status_valid', table.fromStatus, ORDER_STATUSES),
    oneOf('order_status_history_to_status_valid', table.toStatus, ORDER_STATUSES),
    oneOf('order_status_history_event_valid', table.event, [
      ORDER_PLACED_EVENT,
      ...ORDER_EVENT_TYPES,
    ]),
    oneOf('order_status_history_actor_type_valid', table.actorType, ACTORS),
    check(
      'order_status_history_status_changes',
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} <> ${table.toStatus}`,
    ),
    // Only the first row (the order being placed) has no previous status.
    check(
      'order_status_history_first_row',
      sql`(${table.fromStatus} IS NULL) = (${table.event} = ${sql.raw(`'${ORDER_PLACED_EVENT}'`)})`,
    ),
  ],
);
