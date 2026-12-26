import { LOCALES, ROLES } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { emailCheck, id, oneOf, timestamps } from '../database/columns.js';

/** What the admin search looks in; the index below is on exactly this expression (#481). */
export function fullName(table: { firstName: AnyPgColumn; lastName: AnyPgColumn }): SQL {
  return sql`${table.firstName} || ' ' || ${table.lastName}`;
}

/**
 * Users tables (docs/architecture.md, "Users and catalog"), owned by the users module.
 * `addresses` come later: saved addresses with the pickup points they refer to.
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
    /** По батькові, if given (#400). */
    paternalName: text(),
    /**
     * E.164, or null. Unconfirmed until there is SMS verification, and not unique: it only
     * fills in checkout, and proves nothing about who the user is (#400).
     */
    phone: text(),
    role: text({ enum: ROLES }).notNull().default('customer'),
    locale: text({ enum: LOCALES }).notNull().default('uk'),
    /** When the customer proved the address is theirs (#267); null until then. */
    emailVerifiedAt: timestamp({ withTimezone: true }),
    /** SHA-256 of the live verification token (one per user; a new one replaces it). */
    emailVerificationTokenHash: text(),
    /** The token works until then: 24 hours after it was issued (#236 decision 11). */
    emailVerificationExpiresAt: timestamp({ withTimezone: true }),
    /** SHA-256 of the live password reset token (one per user; a new one replaces it). */
    passwordResetTokenHash: text(),
    /** The reset token works until then: an hour after it was emailed. */
    passwordResetExpiresAt: timestamp({ withTimezone: true }),
    /**
     * When an administrator deleted the account (#597): nothing in the row then names anyone. It
     * stays because orders and the audit log refer to it.
     */
    deletedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    unique('users_email_unique').on(table.email),
    // The admin user search matches any part of the email (`ILIKE '%…%'`), which a B-tree
    // index cannot serve (#95). pg_trgm is installed by migration 0008.
    index('users_email_trgm_idx').using('gin', table.email.op('gin_trgm_ops')),
    // The same search looks in the name (#481).
    index('users_full_name_trgm_idx').using('gin', sql`(${fullName(table)}) gin_trgm_ops`),
    emailCheck('users_email_format', table.email),
    check('users_phone_e164', sql`${table.phone} IS NULL OR ${table.phone} ~ '^\\+380\\d{9}$'`),
    oneOf('users_role_valid', table.role, ROLES),
    oneOf('users_locale_valid', table.locale, LOCALES),
    // A token is found by its hash (#267).
    uniqueIndex('users_email_verification_token_hash_key')
      .on(table.emailVerificationTokenHash)
      .where(sql`${table.emailVerificationTokenHash} IS NOT NULL`),
    check(
      'users_email_verification_token_complete',
      sql`(${table.emailVerificationTokenHash} IS NULL) = (${table.emailVerificationExpiresAt} IS NULL)`,
    ),
    // A reset token is found by its hash, like a verification token.
    uniqueIndex('users_password_reset_token_hash_key')
      .on(table.passwordResetTokenHash)
      .where(sql`${table.passwordResetTokenHash} IS NOT NULL`),
    check(
      'users_password_reset_token_complete',
      sql`(${table.passwordResetTokenHash} IS NULL) = (${table.passwordResetExpiresAt} IS NULL)`,
    ),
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
    /** When this session passed the second factor (ADR 0037); null: it has not. */
    secondFactorPassedAt: timestamp({ withTimezone: true }),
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

/**
 * The authenticator app of a staff or admin account (ADR 0037). The secrets are encrypted with
 * `SECOND_FACTOR_KEY` and bound to the user. The second factor is on once `secretSealed` is set.
 */
export const secondFactors = pgTable(
  'second_factors',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    secretSealed: text(),
    /** A set-up in progress, until a code confirms it; `secretSealed` keeps working meanwhile. */
    pendingSecretSealed: text(),
    /** The 30-second step of the last accepted code: that code and earlier ones are refused. */
    lastUsedStep: integer(),
    ...timestamps(),
  },
  (table) => [
    unique('second_factors_user_id_unique').on(table.userId),
    check(
      'second_factors_has_secret',
      sql`${table.secretSealed} IS NOT NULL OR ${table.pendingSecretSealed} IS NOT NULL`,
    ),
    check(
      'second_factors_active_has_step',
      sql`(${table.secretSealed} IS NULL) = (${table.lastUsedStep} IS NULL)`,
    ),
  ],
);

/** One-time codes for a lost phone (ADR 0037). Only their SHA-256 is stored. */
export const secondFactorRecoveryCodes = pgTable(
  'second_factor_recovery_codes',
  {
    id: id(),
    secondFactorId: uuid()
      .notNull()
      .references(() => secondFactors.id, { onDelete: 'cascade' }),
    codeHash: text().notNull(),
    usedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  // Also the index for the foreign key, whose column comes first.
  (table) => [
    unique('second_factor_recovery_codes_code_unique').on(table.secondFactorId, table.codeHash),
  ],
);
