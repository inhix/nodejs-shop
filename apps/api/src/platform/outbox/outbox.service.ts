import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';

import { DRIZZLE } from '../../database/database.module.js';
import type { Database, DbExecutor } from '../../database/drizzle.js';
import { currentTrace } from '../trace-context.js';
import type { EventEnvelope, OutboxEvent } from './outbox-event.js';
import { envelopeOf, outboxEvents } from './outbox.schema.js';

export interface OutboxEntry<P> {
  /** The kind of thing the event is about, e.g. `order`. */
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: P;
}

/**
 * Writes domain events in the caller's transaction (ADR 0018), so an event exists exactly when
 * its state change committed. The worker's relay publishes them.
 */
@Injectable()
export class OutboxService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * Validates the payload, then inserts the event; returns its ID. `executor` is required and
   * should be the transaction that makes the state change: an event written on its own could
   * be published for a change that later rolls back.
   */
  async write<P extends Readonly<Record<string, unknown>>>(
    event: OutboxEvent<P>,
    entry: OutboxEntry<P>,
    executor: DbExecutor,
  ): Promise<string> {
    const parsed = event.schema.safeParse(entry.payload);
    if (!parsed.success) {
      // A programming error: fail the producer's transaction now, not a consumer later.
      // Paths and codes only, never values.
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
      throw new Error(`Invalid payload for event ${event.type}: ${issues.join('; ')}`);
    }
    // The request (or the job a request led to) writing it, if any: its jobs log the same ID.
    const trace = currentTrace();
    const [row] = await executor
      .insert(outboxEvents)
      .values({
        eventType: event.type,
        aggregateType: entry.aggregateType,
        aggregateId: entry.aggregateId,
        payload: parsed.data,
        requestId: trace?.requestId ?? null,
        traceparent: trace?.traceparent ?? null,
      })
      .returning({ id: outboxEvents.id });
    if (row === undefined) throw new Error('Outbox insert returned no row');
    return row.id;
  }

  /** An event as its consumers got it, or undefined once it is deleted (after 7 days). */
  async find(eventId: string): Promise<EventEnvelope<unknown> | undefined> {
    const [row] = await this.db.select().from(outboxEvents).where(eq(outboxEvents.id, eventId));
    return row === undefined ? undefined : envelopeOf(row);
  }

  /**
   * Deletes up to `limit` events published before `cutoff`; returns how many. Unpublished
   * events are never deleted, however old.
   */
  async deletePublishedBefore(cutoff: Date, limit: number): Promise<number> {
    const batch = this.db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(and(isNotNull(outboxEvents.publishedAt), lt(outboxEvents.publishedAt, cutoff)))
      .limit(limit)
      .for('update', { skipLocked: true });
    const deleted = await this.db
      .delete(outboxEvents)
      .where(inArray(outboxEvents.id, batch))
      .returning({ id: outboxEvents.id });
    return deleted.length;
  }
}
