import { isNull, min } from 'drizzle-orm';

import type { DbExecutor } from '../../database/drizzle.js';
import { outboxEvents } from './outbox.schema.js';

/**
 * An unpublished event older than this is stuck: the relay moves events within seconds. Both the
 * worker's log and the API's status page go by it.
 */
export const EVENTS_STUCK_AFTER_MS = 5 * 60_000;

/** The age of the oldest event the relay has not moved yet, or undefined when none waits. */
export async function oldestWaitingEventMs(db: DbExecutor): Promise<number | undefined> {
  const [row] = await db
    .select({ oldest: min(outboxEvents.createdAt) })
    .from(outboxEvents)
    .where(isNull(outboxEvents.publishedAt));
  return row?.oldest == null ? undefined : Date.now() - row.oldest.getTime();
}
