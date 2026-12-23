import { LINE_KINDS } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { productVariants } from '../catalog/catalog.schema.js';
import { id, oneOf, positive, timestamps } from '../database/columns.js';
import { users } from '../users/users.schema.js';

/**
 * Carts (#159). Exactly one owner: a signed-in customer (`user_id`, one cart each) or a guest
 * (`guest_token_hash`, the SHA-256 of the token the Next.js server keeps in a cookie; the token
 * itself is never stored). Guest carts expire 30 days after their last change; customers'
 * carts never do. A cart holds no prices and reserves no stock.
 */
export const carts = pgTable(
  'carts',
  {
    id: id(),
    // Users are anonymized, never deleted (docs/architecture.md).
    userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    guestTokenHash: text(),
    /** Guests only: moved 30 days ahead on every change, deleted by a daily job once past. */
    expiresAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    unique('carts_user_id_unique').on(table.userId),
    unique('carts_guest_token_hash_unique').on(table.guestTokenHash),
    check('carts_one_owner', sql`(${table.userId} IS NULL) <> (${table.guestTokenHash} IS NULL)`),
    check(
      'carts_guest_expiry',
      sql`(${table.guestTokenHash} IS NULL) = (${table.expiresAt} IS NULL)`,
    ),
    // The cleanup job's query.
    index('carts_expires_at_idx').on(table.expiresAt),
  ],
);

/**
 * One line per variant and kind: the variant itself, or one sample of it (ADR 0034). The price is
 * read from the catalog every time, never stored.
 */
export const cartItems = pgTable(
  'cart_items',
  {
    id: id(),
    // Lines belong to their cart (same module): deleting an expired cart deletes them.
    cartId: uuid()
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid()
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    kind: text({ enum: LINE_KINDS }).notNull().default('product'),
    quantity: integer().notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('cart_items_cart_variant_kind_unique').on(table.cartId, table.variantId, table.kind),
    positive('cart_items_quantity_positive', table.quantity),
    oneOf('cart_items_kind_valid', table.kind, LINE_KINDS),
    check('cart_items_one_sample', sql`${table.kind} <> 'sample' OR ${table.quantity} = 1`),
    index('cart_items_variant_id_idx').on(table.variantId),
  ],
);
