import { isNotNull, isNull, sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { id, timestamps } from '../../database/columns.js';

/**
 * The transactional outbox (ADR 0018). A state change writes its events here in the same
 * transaction, through `OutboxService`; the worker's relay moves them to BullMQ and sets
 * `published_at`. Published rows are deleted after 7 days.
 *
 * No `attempts` column (#157): BullMQ counts each consumer's attempts, and a relay that cannot
 * publish means Redis is down, which the relay reports as stuck events.
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    /** `<aggregate>.<verb>`, e.g. `order.placed`. */
    eventType: text().notNull(),
    /** The kind of thing the event is about, e.g. `order`. No FK: any module. */
    aggregateType: text().notNull(),
    aggregateId: uuid().notNull(),
    /** IDs and small facts only, never personal data (#157). Validated by the event's schema. */
    payload: jsonb().$type<Readonly<Record<string, unknown>>>().notNull(),
    publishedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check('outbox_events_type_format', sql`${table.eventType} ~ '^[a-z][a-z_]*\\.[a-z][a-z_]*$'`),
    check('outbox_events_aggregate_type_format', sql`${table.aggregateType} ~ '^[a-z][a-z_]*$'`),
    check('outbox_events_payload_object', sql`jsonb_typeof(${table.payload}) = 'object'`),
    // The relay's query: unpublished rows, oldest first.
    index('outbox_events_unpublished_idx')
      .on(table.createdAt, table.id)
      .where(isNull(table.publishedAt)),
    // The retention job's query: rows published before a cut-off.
    index('outbox_events_published_idx').on(table.publishedAt).where(isNotNull(table.publishedAt)),
  ],
);
