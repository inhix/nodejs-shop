import { parseArgs } from 'node:util';

import { asc, count, gte } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '../../database/drizzle.js';
import { outboxEvents } from './outbox.schema.js';

/** Further back, more finished work would run again, and nothing in Redis would stop it. */
export const REQUEUE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const USAGE = `Queue events again whose jobs Redis lost.

Usage: pnpm --filter @shop/api requeue-events --since <time> [--yes]

  --since <time>  events queued from this time on, at most 24 hours ago, with its time zone,
                  e.g. 2026-12-27T14:30:00+02:00
  --yes           queue them again; without it, they are only counted

Take a time 6 hours before Redis failed: a job may have been waiting that long to be tried again.
`;

const sinceSchema = z.iso.datetime({ offset: true });

interface Output {
  out(line: string): void;
  error(line: string): void;
}

/**
 * For developers, after Redis lost data (#589, docs/runbooks/money-problems.md). Marks the events
 * as not published, so the worker's relay queues them again (ADR 0018). A job Redis still has is
 * not added twice, and one that already did its work finds it done: handlers are idempotent. Exit
 * codes: 0 done, 2 wrong usage.
 */
export async function requeueEvents(
  argv: readonly string[],
  io: Output,
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const options = parseOptions(argv);
  if (typeof options === 'string') {
    io.error(`${options}\n\n${USAGE}`);
    return 2;
  }
  const { since, yes } = options;
  const age = now.getTime() - since.getTime();
  if (age < 0 || age > REQUEUE_MAX_AGE_MS) {
    io.error(`--since must be within the last 24 hours, not ${since.toISOString()}\n\n${USAGE}`);
    return 2;
  }

  // Only published events have the time, so waiting ones are left alone.
  const queuedSince = gte(outboxEvents.publishedAt, since);
  if (yes) {
    const requeued = await db
      .update(outboxEvents)
      .set({ publishedAt: null, nextAttemptAt: null })
      .where(queuedSince)
      .returning({ id: outboxEvents.id });
    io.out(`${String(requeued.length)} events will be queued again. The worker must be running.`);
    return 0;
  }
  const byType = await db
    .select({ type: outboxEvents.eventType, events: count() })
    .from(outboxEvents)
    .where(queuedSince)
    .groupBy(outboxEvents.eventType)
    .orderBy(asc(outboxEvents.eventType));
  for (const { type, events } of byType) io.out(`${String(events).padStart(6)}  ${type}`);
  const total = byType.reduce((sum, { events }) => sum + events, 0);
  io.out(`${String(total)} events since ${since.toISOString()}. Nothing changed; add --yes.`);
  return 0;
}

/** The options, or what is wrong with them. */
function parseOptions(argv: readonly string[]): { since: Date; yes: boolean } | string {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { since: { type: 'string' }, yes: { type: 'boolean', default: false } },
      strict: true,
    }));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const since = sinceSchema.safeParse(values.since);
  if (!since.success) return '--since needs a time with its time zone';
  return { since: new Date(since.data), yes: values.yes };
}
