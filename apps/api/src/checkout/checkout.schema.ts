import { DISCOUNT_KINDS } from '@shop/contracts';
import type { DiscountKind } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { emailCheck, id, nonNegative, oneOf, timestamps, version } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { users } from '../users/users.schema.js';

/**
 * Discount codes (#236 decision 12, #271): a fixed amount or a percent off the subtotal. The
 * checkout module owns them (docs/architecture.md); staff manage them under
 * `/admin/discount-codes`.
 */
export const discountCodes = pgTable(
  'discount_codes',
  {
    id: id(),
    /** Upper-cased; what customers type is upper-cased before it is compared. */
    code: text().notNull(),
    kind: text().$type<DiscountKind>().notNull(),
    /** `percent`: 1–100; `fixed`: kopiykas off. */
    value: integer().notNull(),
    /** Kopiykas the subtotal must reach. */
    minOrderAmount: integer().notNull().default(0),
    startsAt: timestamp({ withTimezone: true }),
    endsAt: timestamp({ withTimezone: true }),
    /** Uses in all; null for no limit. */
    maxRedemptions: integer(),
    /**
     * Uses so far, kept with the redemptions under this row's lock (4l-2), so the limit is checked
     * without counting rows.
     */
    redemptionCount: integer().notNull().default(0),
    active: boolean().notNull().default(true),
    note: text(),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('discount_codes_code_key').on(table.code),
    // The staff list searches any part of the code (`ILIKE '%…%'`), like the user search (#95).
    index('discount_codes_code_trgm_idx').using('gin', table.code.op('gin_trgm_ops')),
    oneOf('discount_codes_kind_valid', table.kind, DISCOUNT_KINDS),
    check('discount_codes_code_format', sql`${table.code} ~ '^[A-Z0-9-]{4,32}$'`),
    check(
      'discount_codes_value_range',
      sql`(${table.kind} = 'percent' AND ${table.value} BETWEEN 1 AND 100) OR (${table.kind} = 'fixed' AND ${table.value} > 0)`,
    ),
    nonNegative('discount_codes_min_order_amount_non_negative', table.minOrderAmount),
    nonNegative('discount_codes_redemption_count_non_negative', table.redemptionCount),
    check(
      'discount_codes_max_redemptions_positive',
      sql`${table.maxRedemptions} IS NULL OR ${table.maxRedemptions} > 0`,
    ),
    check(
      'discount_codes_window_valid',
      sql`${table.startsAt} IS NULL OR ${table.endsAt} IS NULL OR ${table.endsAt} > ${table.startsAt}`,
    ),
  ],
);

export const DISCOUNT_REDEMPTION_STATUSES = ['active', 'released'] as const;
export type DiscountRedemptionStatus = (typeof DISCOUNT_REDEMPTION_STATUSES)[number];

/**
 * One use of a code by one order (4l-2). Who used it is kept three ways, so "once per customer"
 * holds for guests too (#271, decision 2). An order cancelled or expired before payment releases
 * its redemption (decision 3).
 */
export const discountRedemptions = pgTable(
  'discount_redemptions',
  {
    id: id(),
    discountCodeId: uuid()
      .notNull()
      .references(() => discountCodes.id, { onDelete: 'restrict' }),
    // Orders are never deleted.
    orderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** E.164, as on the order. */
    customerPhone: text().notNull(),
    /** Lower-cased, as on the order. */
    customerEmail: text().notNull(),
    /** Kopiykas taken off this order. */
    amount: integer().notNull(),
    status: text().$type<DiscountRedemptionStatus>().notNull().default('active'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('discount_redemptions_order_id_key').on(table.orderId),
    // For the foreign key: the three below leave out released uses (#484).
    index('discount_redemptions_discount_code_id_idx').on(table.discountCodeId),
    // "Has this customer used this code?" by phone, email or account, among live uses.
    index('discount_redemptions_code_phone_idx')
      .on(table.discountCodeId, table.customerPhone)
      .where(sql`${table.status} = 'active'`),
    index('discount_redemptions_code_email_idx')
      .on(table.discountCodeId, table.customerEmail)
      .where(sql`${table.status} = 'active'`),
    index('discount_redemptions_code_user_idx')
      .on(table.discountCodeId, table.userId)
      .where(sql`${table.status} = 'active'`),
    index('discount_redemptions_user_id_idx').on(table.userId),
    oneOf('discount_redemptions_status_valid', table.status, DISCOUNT_REDEMPTION_STATUSES),
    check('discount_redemptions_amount_positive', sql`${table.amount} > 0`),
    check('discount_redemptions_phone_e164', sql`${table.customerPhone} ~ '^\\+380\\d{9}$'`),
    emailCheck('discount_redemptions_email_format', table.customerEmail),
  ],
);

/**
 * Cash on delivery blocked for a phone or an account (#299, #236 decision 13). A block stays until
 * staff lift it; lifting keeps the row (who and when), so the history stays.
 */
export const codBlocks = pgTable(
  'cod_blocks',
  {
    id: id(),
    /** E.164; or null for an account block. */
    phone: text(),
    userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    reason: text().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid().references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    // One active block per phone and per account; checkout looks them up by these.
    uniqueIndex('cod_blocks_active_phone_key')
      .on(table.phone)
      .where(sql`${table.liftedAt} IS NULL AND ${table.phone} IS NOT NULL`),
    uniqueIndex('cod_blocks_active_user_key')
      .on(table.userId)
      .where(sql`${table.liftedAt} IS NULL AND ${table.userId} IS NOT NULL`),
    index('cod_blocks_user_id_idx').on(table.userId),
    index('cod_blocks_created_by_idx').on(table.createdBy),
    index('cod_blocks_lifted_by_idx').on(table.liftedBy),
    check('cod_blocks_phone_or_user', sql`(${table.phone} IS NULL) <> (${table.userId} IS NULL)`),
    check(
      'cod_blocks_phone_e164',
      sql`${table.phone} IS NULL OR ${table.phone} ~ '^\\+380\\d{9}$'`,
    ),
    check(
      'cod_blocks_lifted_together',
      sql`(${table.liftedAt} IS NULL) = (${table.liftedBy} IS NULL)`,
    ),
  ],
);
