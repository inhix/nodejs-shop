import { isNotNull, isNull, sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { id, timestamps } from '../../database/columns.js';

/**
 * The transactional outbox (ADR 0018). A state change writes its events here in the same
 * transaction, through `OutboxService`; the worker's relay moves them to BullMQ and sets
 * `published_at`. Published rows are deleted after 7 days.
 *
 * No `attempts` column (#157): BullMQ counts each consumer's attempts, and a relay that cannot
 * publish means Redis is down, which the relay reports as stuck events. A single row Redis
 * refuses for good is set aside with `next_attempt_at` instead, so it does not hold back newer
 * events (#183 I10, #230).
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
    /**
     * Set when Redis refused this row on its own: the relay skips it until then, so newer rows
     * fill its batches (#230). Null for every row that was never refused.
     */
    nextAttemptAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check('outbox_events_type_format', sql`${table.eventType} ~ '^[a-z][a-z_]*\\.[a-z][a-z_]*$'`),
    check('outbox_events_aggregate_type_format', sql`${table.aggregateType} ~ '^[a-z][a-z_]*$'`),
    check('outbox_events_payload_object', sql`jsonb_typeof(${table.payload}) = 'object'`),
    // The relay's query: unpublished rows, oldest first. Rows set aside (`next_attempt_at` ahead)
    // are rare, so the query filters them here rather than in another index (#230, Q2).
    index('outbox_events_unpublished_idx')
      .on(table.createdAt, table.id)
      .where(isNull(table.publishedAt)),
    // The retention job's query: rows published before a cut-off.
    index('outbox_events_published_idx').on(table.publishedAt).where(isNotNull(table.publishedAt)),
  ],
);
