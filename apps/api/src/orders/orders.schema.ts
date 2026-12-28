import { LINE_KINDS, LOCALES, MEASURES, ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import type {
  DeliverySnapshot,
  Measure,
  OrderStatus,
  PaymentMethod,
  VariantAttributes,
} from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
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

import { productVariants } from '../catalog/catalog.schema.js';
import {
  currency,
  emailCheck,
  id,
  localizedText,
  localizedTextCheck,
  moneyAmount,
  nonNegative,
  oneOf,
  sqlList,
  timestamps,
} from '../database/columns.js';
import { pickupPoints } from '../shipping/shipping.schema.js';
import { users } from '../users/users.schema.js';
import {
  ACTORS,
  CARD_ONLY_STATUSES,
  COD_ONLY_STATUSES,
  initialStatus,
  ORDER_EVENT_TYPES,
  TRANSITIONS,
} from './order-state-machine.js';

/**
 * Orders tables (docs/architecture.md, "Orders and payments"), owned by the orders module.
 * `status` changes only through the state machine (ADR 0011); the CHECKs below are built from
 * the same lists, so the database and the code cannot disagree on which values exist.
 *
 * Delivery (#245): checkout always sets `pickup_point_id` and `delivery_snapshot`; they stay
 * nullable for orders placed before it, and the database checks they come together.
 *
 * The database also refuses a status change that is not in `TRANSITIONS`, and any change to
 * `order_status_history` (triggers in migration 0015, #113). Rules that span rows are kept by
 * the service that writes them, in one transaction: the line totals add up to
 * `subtotal_amount`, and every status change writes `order_status_history`.
 */

/**
 * A cash-on-delivery order is open until its money is collected: placed, being packed, or on its
 * way. Checkout allows a phone a limited number at once (#167).
 */
export const OPEN_COD_STATUSES = ['confirmed', 'fulfilling', 'shipped'] as const;

/**
 * Statuses in which the customer has bought the goods (ADR 0036): card orders once paid, COD orders
 * only once sent, because anyone can place one with an invented phone number (#425 N13). Not
 * unpaid, cancelled, returned, or being refunded.
 */
export const BOUGHT_STATUSES = {
  card: ['paid', 'fulfilling', 'shipped', 'delivered', 'completed'],
  cod: ['shipped', 'delivered', 'completed'],
} as const satisfies Record<PaymentMethod, readonly OrderStatus[]>;

/** The first history row of an order has no `from_status`; its event is the order being placed. */
export const ORDER_PLACED_EVENT = 'order_placed';

/**
 * Every history row the state machine can write, as `from:event:to` (an empty `from` for the
 * first row). Built from `TRANSITIONS`, so the database check cannot drift from the code.
 */
export const HISTORY_STEPS: readonly string[] = [
  ...new Set([
    ...(['card', 'cod'] as const).map(
      (method) => `:${ORDER_PLACED_EVENT}:${initialStatus(method)}`,
    ),
    ...TRANSITIONS.map((step) => `${step.from}:${step.event}:${step.to}`),
  ]),
];

export const orders = pgTable(
  'orders',
  {
    id: id(),
    /** Shown to customers (№100001). Gaps after a rolled-back insert are normal. */
    number: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity({ startWith: 100_001 }),
    /** The customer's account; null for a guest order. */
    userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /**
     * Guest orders only: SHA-256 of the token that opens the order page (#165), for lookups.
     */
    accessTokenHash: text(),
    /**
     * Guest checkout orders only: the same token, encrypted with `ORDER_TOKEN_KEY` and bound to
     * `checkout_key`, so a repeated checkout returns the token already sent (#182 H3). Null for
     * guest orders placed before that, which get a new token on a repeat instead.
     */
    accessTokenSealed: text(),
    /**
     * Checkout's idempotency key (#167): a hash of who checked out and their `Idempotency-Key`,
     * so a repeated checkout finds this order instead of placing a second one.
     */
    checkoutKey: text(),
    /**
     * A hash of what that checkout asked for (payment method, customer, locale): a repeat with
     * the same key but a different request is refused, not answered with this order (#182 H8).
     */
    checkoutFingerprint: text(),
    /**
     * Guest orders: SHA-256 of the cart token they were checked out from, so unpaid card orders
     * can be counted per guest as they are per customer (#182 H4). The token itself is not kept.
     */
    guestCartTokenHash: text(),
    status: text({ enum: ORDER_STATUSES }).notNull(),
    /**
     * When `status` last changed: the completion job finds orders delivered 14+ days ago. The
     * database sets it on every status change (trigger in migration `0016`), so code never does.
     */
    statusChangedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    paymentMethod: text({ enum: PAYMENT_METHODS }).notNull(),
    customerEmail: text().notNull(),
    customerPhone: text().notNull(),
    /** In Ukrainian letters: Nova Poshta needs Cyrillic names on a recipient-paid parcel (#245). */
    customerLastName: text().notNull(),
    customerFirstName: text().notNull(),
    /** По батькові; optional. */
    customerPaternalName: text(),
    /** The pickup point chosen at checkout (shipping's table, ADR 0020). */
    pickupPointId: uuid().references(() => pickupPoints.id, { onDelete: 'restrict' }),
    /** The point as it was at purchase, like the price snapshot on order items. */
    deliverySnapshot: jsonb().$type<DeliverySnapshot>(),
    /** What the customer asked for at checkout (#705). Never sent to a provider, never logged. */
    customerNote: text(),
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
    unique('orders_access_token_hash_unique').on(table.accessTokenHash),
    unique('orders_checkout_key_unique').on(table.checkoutKey),
    // A guest order is opened by its token; a customer's by their session, never a token.
    check(
      'orders_token_for_guests',
      sql`(${table.userId} IS NULL) = (${table.accessTokenHash} IS NOT NULL)`,
    ),
    // Only a guest order comes from a guest cart.
    check(
      'orders_guest_cart_for_guests',
      sql`${table.guestCartTokenHash} IS NULL OR ${table.userId} IS NULL`,
    ),
    // Checkout counts a guest's unpaid card orders (#182 H4); a customer's use orders_user_id_idx.
    index('orders_guest_cart_unpaid_idx')
      .on(table.guestCartTokenHash)
      .where(sql`${table.status} = 'pending_payment'`),
    // Only a guest order has a token to keep.
    check(
      'orders_sealed_token_for_guests',
      sql`${table.accessTokenSealed} IS NULL OR ${table.userId} IS NULL`,
    ),
    // The hourly clean-up of sealed guest tokens reads only orders that still have one.
    index('orders_sealed_token_idx')
      .on(table.createdAt)
      .where(sql`${table.accessTokenSealed} IS NOT NULL`),
    // A customer's order list.
    index('orders_user_id_idx').on(table.userId),
    // A verified customer's guest orders, by email (#269).
    index('orders_guest_customer_email_idx')
      .on(table.customerEmail)
      .where(sql`${table.userId} IS NULL`),
    // Staff's order list, newest first, with or without a status filter (#247).
    index('orders_created_at_id_idx').on(table.createdAt, table.id),
    index('orders_status_created_at_id_idx').on(table.status, table.createdAt, table.id),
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
    // Without a deadline the expiry job never finds the order, and its stock stays reserved.
    check(
      'orders_payment_due_while_pending',
      sql`${table.status} <> 'pending_payment' OR ${table.paymentDueAt} IS NOT NULL`,
    ),
    check(
      'orders_card_only_statuses',
      sql`${table.paymentMethod} = 'card' OR ${table.status} NOT IN (${sqlList(CARD_ONLY_STATUSES)})`,
    ),
    check(
      'orders_cod_only_statuses',
      sql`${table.paymentMethod} = 'cod' OR ${table.status} NOT IN (${sqlList(COD_ONLY_STATUSES)})`,
    ),
    // Totals are compared with what the provider says was paid: one currency, as for prices.
    check('orders_currency_uah', sql`${table.currency} = 'UAH'`),
    check('orders_customer_phone_e164', sql`${table.customerPhone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    emailCheck('orders_customer_email_format', table.customerEmail),
    check('orders_customer_last_name_present', sql`btrim(${table.customerLastName}) <> ''`),
    check('orders_customer_first_name_present', sql`btrim(${table.customerFirstName}) <> ''`),
    check(
      'orders_customer_paternal_name_present',
      sql`${table.customerPaternalName} IS NULL OR btrim(${table.customerPaternalName}) <> ''`,
    ),
    check(
      'orders_customer_note_present',
      sql`${table.customerNote} IS NULL OR btrim(${table.customerNote}) <> ''`,
    ),
    // Checkout sets both or, for orders placed before #245, neither.
    check(
      'orders_delivery_complete',
      sql`(${table.pickupPointId} IS NULL) = (${table.deliverySnapshot} IS NULL)`,
    ),
    index('orders_pickup_point_id_idx').on(table.pickupPointId),
    // Reservation expiry job: unpaid card orders past their due time, paged by (due, id) (#185 J16).
    index('orders_payment_due_idx')
      .on(table.paymentDueAt, table.id)
      .where(sql`${table.status} = 'pending_payment'`),
    // Checkout's COD limit (#167): a phone's cash-on-delivery orders still on their way.
    index('orders_open_cod_phone_idx')
      .on(table.customerPhone)
      .where(
        sql`${table.paymentMethod} = 'cod' AND ${table.status} IN (${sqlList(OPEN_COD_STATUSES)})`,
      ),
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
    /** The variant's size, colour and so on: variants can be edited later (#113, D11). */
    variantAttributes: jsonb().$type<VariantAttributes>().notNull(),
    unitPriceAmount: moneyAmount(),
    quantity: integer().notNull(),
    lineTotalAmount: moneyAmount(),
    // ADR 0032: how the variant was counted when bought; fabric's quantity is in 10 cm steps
    // and its unit price per 10 cm, so the line total stays unit price × quantity.
    measure: text().$type<Measure>().notNull().default('piece'),
    /** The variant itself, or one 10×10 cm sample of it, priced as a sample (ADR 0034). */
    kind: text({ enum: LINE_KINDS }).notNull().default('product'),
    ...timestamps(),
  },
  (table) => [
    // Also serves as the index on order_id (leading column).
    unique('order_items_order_variant_kind_unique').on(table.orderId, table.variantId, table.kind),
    index('order_items_variant_id_idx').on(table.variantId),
    check('order_items_quantity_positive', sql`${table.quantity} > 0`),
    oneOf('order_items_measure_known', table.measure, MEASURES),
    oneOf('order_items_kind_valid', table.kind, LINE_KINDS),
    check(
      'order_items_one_sample',
      sql`${table.kind} <> 'sample' OR (${table.quantity} = 1 AND ${table.measure} = 'piece')`,
    ),
    nonNegative('order_items_unit_price_amount_non_negative', table.unitPriceAmount),
    check(
      'order_items_line_total_adds_up',
      sql`${table.lineTotalAmount} = ${table.unitPriceAmount} * ${table.quantity}`,
    ),
    localizedTextCheck('order_items_product_name_localized', table.productName),
    check('order_items_sku_present', sql`btrim(${table.sku}) <> ''`),
    check(
      'order_items_variant_attributes_object',
      sql`jsonb_typeof(${table.variantAttributes}) = 'object'`,
    ),
  ],
);

/** What staff write to each other about an order (#705); a deleted one keeps no text. */
export const orderStaffNotes = pgTable(
  'order_staff_notes',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    authorId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    text: text(),
    deletedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('order_staff_notes_order_id_created_at_idx').on(table.orderId, table.createdAt),
    index('order_staff_notes_author_id_idx').on(table.authorId),
    check(
      'order_staff_notes_text_present',
      sql`${table.text} IS NULL OR btrim(${table.text}) <> ''`,
    ),
    check(
      'order_staff_notes_deleted_without_text',
      sql`(${table.text} IS NULL) = (${table.deletedAt} IS NOT NULL)`,
    ),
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
    /** The user who acted, when a person did. */
    actorId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** Staff's reason, e.g. for a cancel (#247); shown in the staff timeline. */
    note: text(),
    ...timestamps(),
  },
  (table) => [
    index('order_status_history_order_id_created_at_idx').on(table.orderId, table.createdAt),
    index('order_status_history_actor_id_idx').on(table.actorId),
    // An order is placed once.
    uniqueIndex('order_status_history_one_first_row')
      .on(table.orderId)
      .where(sql`${table.fromStatus} IS NULL`),
    oneOf('order_status_history_from_status_valid', table.fromStatus, ORDER_STATUSES),
    oneOf('order_status_history_to_status_valid', table.toStatus, ORDER_STATUSES),
    oneOf('order_status_history_event_valid', table.event, [
      ORDER_PLACED_EVENT,
      ...ORDER_EVENT_TYPES,
    ]),
    oneOf('order_status_history_actor_type_valid', table.actorType, ACTORS),
    check(
      'order_status_history_note_present',
      sql`${table.note} IS NULL OR btrim(${table.note}) <> ''`,
    ),
    check(
      'order_status_history_status_changes',
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} <> ${table.toStatus}`,
    ),
    // Only the first row (the order being placed) has no previous status.
    check(
      'order_status_history_first_row',
      sql`(${table.fromStatus} IS NULL) = (${table.event} = ${sql.raw(`'${ORDER_PLACED_EVENT}'`)})`,
    ),
    // Each row is a step the state machine can take (#113, D4).
    check(
      'order_status_history_transition_valid',
      sql`coalesce(${table.fromStatus}, '') || ':' || ${table.event} || ':' || ${table.toStatus} IN (${sqlList(HISTORY_STEPS)})`,
    ),
  ],
);
