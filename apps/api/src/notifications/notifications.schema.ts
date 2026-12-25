import { LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { id, oneOf, timestamps } from '../database/columns.js';

export const EMAIL_STATUSES = ['pending', 'sent', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/**
 * Every email we mean to send (ADR 0023): one row per email, so a job that runs twice sends once.
 * The address itself is never stored: it is read from the order or user when sending, and only
 * its hash is kept, for lookups.
 */
export const emailMessages = pgTable(
  'email_messages',
  {
    id: id(),
    /** `{eventId}.{template}`, or `{purpose}.{entityId}.{n}` for emails no event causes. */
    dedupKey: text().notNull(),
    /** e.g. `order_placed`. */
    template: text().notNull(),
    locale: text().$type<Locale>().notNull(),
    /** SHA-256 (hex) of the lowercased address. */
    recipientHash: text().notNull(),
    status: text().$type<EmailStatus>().notNull().default('pending'),
    /** SES `MessageId`, or Mailpit's ID in development. */
    providerMessageId: text(),
    sentAt: timestamp({ withTimezone: true }),
    /**
     * Why it will not be sent: the provider's error name, `gave_up` (waited 3 days), or
     * `outdated` (no longer true or useful).
     */
    failureReason: text(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('email_messages_dedup_key_key').on(table.dedupKey),
    index('email_messages_recipient_hash_idx').on(table.recipientHash),
    oneOf('email_messages_locale_valid', table.locale, LOCALES),
    oneOf('email_messages_status_valid', table.status, EMAIL_STATUSES),
    check('email_messages_recipient_hash_sha256', sql`${table.recipientHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'email_messages_sent_has_time',
      sql`${table.status} <> 'sent' OR ${table.sentAt} IS NOT NULL`,
    ),
  ],
);
