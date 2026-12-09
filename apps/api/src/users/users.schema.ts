import { LOCALES, ROLES } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { emailCheck, id, oneOf, timestamps } from '../database/columns.js';

/**
 * Users tables (docs/architecture.md, "Users and catalog"), owned by the users module.
 * `phone` and `addresses` come later: an account phone with SMS verification, and saved
 * addresses with the pickup points they refer to (Phase 4).
 */
export const users = pgTable(
  'users',
  {
    id: id(),
    /** Trimmed and lower-cased before it is stored, so lookups are exact. */
    email: text().notNull(),
    /** Argon2id in PHC format (ADR 0012). */
    passwordHash: text().notNull(),
    firstName: text().notNull(),
    lastName: text().notNull(),
    role: text({ enum: ROLES }).notNull().default('customer'),
    locale: text({ enum: LOCALES }).notNull().default('uk'),
    ...timestamps(),
  },
  (table) => [
    unique('users_email_unique').on(table.email),
    // The admin user search matches any part of the email (`ILIKE '%…%'`), which a B-tree
    // index cannot serve (#95). pg_trgm is installed by migration 0008.
    index('users_email_trgm_idx').using('gin', table.email.op('gin_trgm_ops')),
    emailCheck('users_email_format', table.email),
    oneOf('users_role_valid', table.role, ROLES),
    oneOf('users_locale_valid', table.locale, LOCALES),
  ],
);

/**
 * Sessions (ADR 0012). Only the SHA-256 of the token is stored; the `id` lets "your devices"
 * lists, revocation and the audit log refer to a session without it.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    tokenHash: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Sliding: moved forward when less than half of the idle window is left. */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** Staff only: the session ends here however active it is. */
    absoluteExpiresAt: timestamp({ withTimezone: true }),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Truncated; no IP address is stored. */
    userAgent: text(),
    ...timestamps(),
  },
  (table) => [
    unique('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_id_idx').on(table.userId),
    // For the hourly cleanup job's `expires_at <= now` (#155).
    index('sessions_expires_at_idx').on(table.expiresAt),
    check(
      'sessions_expiry_within_absolute',
      sql`${table.absoluteExpiresAt} IS NULL OR ${table.expiresAt} <= ${table.absoluteExpiresAt}`,
    ),
  ],
);
