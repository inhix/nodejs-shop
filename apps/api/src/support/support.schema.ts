import { LOCALES, SUPPORT_REQUEST_KINDS, SUPPORT_REQUEST_STATUSES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { id, oneOf, positive, timestamps, version } from '../database/columns.js';
import { users } from '../users/users.schema.js';

/**
 * Messages from the form on the contacts page (#695), for `SUPPORT_RETENTION_MS`. Kept so that an
 * email outage loses none, and for the staff's list of requests.
 */
export const supportMessages = pgTable(
  'support_messages',
  {
    id: id(),
    name: text().notNull(),
    email: text().notNull(),
    message: text().notNull(),
    /** As the sender typed it, so not a reference: it proves nothing about the order. */
    orderNumber: bigint({ mode: 'number' }),
    locale: text().$type<Locale>().notNull(),
    ...timestamps(),
  },
  (table) => [
    oneOf('support_messages_locale_valid', table.locale, LOCALES),
    positive('support_messages_order_number_positive', table.orderNumber),
  ],
);

/**
 * What waits for staff, whatever a customer sent (#820, ADR 0057): who took it and whether it is
 * done. What was sent is in a table of its own, and its deletion takes the request along.
 */
export const supportRequests = pgTable(
  'support_requests',
  {
    id: id(),
    kind: text({ enum: SUPPORT_REQUEST_KINDS }).notNull(),
    status: text({ enum: SUPPORT_REQUEST_STATUSES }).notNull().default('waiting'),
    messageId: uuid()
      .unique('support_requests_message_id_unique')
      .references(() => supportMessages.id, { onDelete: 'cascade' }),
    /** Who took it, or finished it. NULL on one done before requests had a page. */
    assigneeId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    doneAt: timestamp({ withTimezone: true }),
    /** When staff were reminded that nobody had taken it: once (#620, Q6). */
    remindedAt: timestamp({ withTimezone: true }),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    // The staff's list: open ones by age, done ones from the newest.
    index('support_requests_open_idx')
      .on(table.id)
      .where(sql`${table.status} <> 'done'`),
    index('support_requests_done_idx')
      .on(table.id)
      .where(sql`${table.status} = 'done'`),
    index('support_requests_assignee_id_idx').on(table.assigneeId),
    oneOf('support_requests_kind_valid', table.kind, SUPPORT_REQUEST_KINDS),
    oneOf('support_requests_status_valid', table.status, SUPPORT_REQUEST_STATUSES),
    check(
      'support_requests_message_of_kind',
      sql`(${table.kind} = 'message') = (${table.messageId} IS NOT NULL)`,
    ),
    check(
      'support_requests_assignee_of_status',
      sql`CASE ${table.status}
        WHEN 'waiting' THEN ${table.assigneeId} IS NULL
        WHEN 'taken' THEN ${table.assigneeId} IS NOT NULL
        ELSE true
      END`,
    ),
    check(
      'support_requests_done_at_when_done',
      sql`(${table.status} = 'done') = (${table.doneAt} IS NOT NULL)`,
    ),
    positive('support_requests_version_positive', table.version),
  ],
);
