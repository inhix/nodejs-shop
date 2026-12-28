import { LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { bigint, pgTable, text } from 'drizzle-orm/pg-core';

import { id, oneOf, positive, timestamps } from '../database/columns.js';

/**
 * Messages from the form on the contacts page (#695), for `SUPPORT_RETENTION_MS`. Kept so that an
 * email outage loses none, and for the staff's list of requests later (#620).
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
