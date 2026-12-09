import { setTimeout as sleep } from 'node:timers/promises';

import { Logger } from '@nestjs/common';
import { asc, inArray, isNull, min, sql } from 'drizzle-orm';

import type { Database } from '../../database/drizzle.js';
import type { JobHandler } from '../queue/job-handler.js';
import type { JobRunner } from '../queue/job-runner.js';
import type { QueueName } from '../queue/queues.js';
import type { EventEnvelope } from './outbox-event.js';
import { outboxEvents } from './outbox.schema.js';

export interface OutboxRelayOptions {
  /** Pause between passes when the outbox is empty. ADR 0018: one second. */
  readonly pollMs?: number;
  readonly batchSize?: number;
  /** How long a pass waits for Redis while it holds the rows' locks (#157, decision 4). */
  readonly addTimeoutMs?: number;
  /** An unpublished event older than this is logged as an error. */
  readonly stuckAfterMs?: number;
}

const DEFAULTS = {
  pollMs: 1_000,
  batchSize: 100,
  addTimeoutMs: 5_000,
  stuckAfterMs: 5 * 60_000,
} as const;

/** Errors repeat every pass while Redis is down; log them at most this often. */
const LOG_INTERVAL_MS = 60_000;

interface Route {
  readonly queue: QueueName;
  readonly consumer: string;
}

type OutboxRow = typeof outboxEvents.$inferSelect;

/**
 * Moves outbox events to BullMQ (ADR 0018), in the worker. Each pass locks a batch of
 * unpublished rows (`SKIP LOCKED`, so several workers can relay at once), adds one job per
 * consumer, marks the rows published and commits. If adding fails or takes too long, the pass
 * rolls back and the next one tries again. A job ID is `{eventId}.{consumer}` and BullMQ
 * ignores an add whose ID exists, so a pass that added jobs but did not commit adds nothing
 * twice when it is repeated.
 */
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly routes: ReadonlyMap<string, readonly Route[]>;
  private readonly options: Required<OutboxRelayOptions>;
  private running: Promise<void> | undefined;
  private stopping = false;
  private lastFailureLog = Number.NEGATIVE_INFINITY;
  private lastBacklogCheck = Number.NEGATIVE_INFINITY;
  private lastStuckLog = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly db: Database,
    private readonly runner: JobRunner,
    handlers: readonly JobHandler[],
    options: OutboxRelayOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
    const routes = new Map<string, Route[]>();
    for (const handler of handlers) {
      if (handler.consumes === undefined) continue;
      const list = routes.get(handler.consumes.type) ?? [];
      list.push({ queue: handler.queue, consumer: handler.name });
      routes.set(handler.consumes.type, list);
    }
    this.routes = routes;
  }

  /** Starts polling. Call after the job runner has started (it owns the queues). */
  start(): void {
    this.stopping = false;
    this.running = this.loop();
  }

  /** Stops polling and waits for a pass in progress; call before the job runner closes. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  /**
   * One pass: publishes up to a batch of events and returns how many it published. Throws if
   * Redis did not take the jobs; nothing is marked published then.
   */
  async publishBatch(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(outboxEvents)
        .where(isNull(outboxEvents.publishedAt))
        .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id))
        .limit(this.options.batchSize)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return 0;
      await this.addJobs(rows);
      await tx
        .update(outboxEvents)
        .set({ publishedAt: sql`now()` })
        .where(
          inArray(
            outboxEvents.id,
            rows.map((row) => row.id),
          ),
        );
      return rows.length;
    });
  }

  /**
   * Logs an error when the oldest unpublished event is older than `stuckAfterMs`: the relay
   * should have moved it, so Redis has been down or the relay has failed for that long.
   * Returns the oldest unpublished event's age in ms, or undefined when there is none.
   */
  async checkBacklog(): Promise<number | undefined> {
    const [row] = await this.db
      .select({ oldest: min(outboxEvents.createdAt) })
      .from(outboxEvents)
      .where(isNull(outboxEvents.publishedAt));
    if (row?.oldest == null) return undefined;
    const age = Date.now() - row.oldest.getTime();
    if (age >= this.options.stuckAfterMs) {
      const now = Date.now();
      if (now - this.lastStuckLog >= LOG_INTERVAL_MS) {
        this.lastStuckLog = now;
        this.logger.error(
          { oldestAgeMs: age },
          'Outbox events are not being published; jobs wait until Redis and the relay work',
        );
      }
    }
    return age;
  }

  private async addJobs(rows: readonly OutboxRow[]): Promise<void> {
    const byQueue = new Map<
      QueueName,
      { name: string; data: EventEnvelope<unknown>; opts: { jobId: string } }[]
    >();
    for (const row of rows) {
      const envelope: EventEnvelope<unknown> = {
        eventId: row.id,
        type: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        occurredAt: row.createdAt.toISOString(),
        payload: row.payload,
      };
      for (const route of this.routes.get(row.eventType) ?? []) {
        const jobs = byQueue.get(route.queue) ?? [];
        jobs.push({
          name: route.consumer,
          data: envelope,
          opts: { jobId: `${row.id}.${route.consumer}` },
        });
        byQueue.set(route.queue, jobs);
      }
    }
    // An event nobody consumes yet is simply marked published.
    if (byQueue.size === 0) return;
    const adding = Promise.all(
      [...byQueue].map(([queue, jobs]) => this.runner.queue(queue).addBulk(jobs)),
    );
    // The rows stay locked while we wait, so never wait long (#157, decision 4). If the add
    // completes after the timeout, the next pass re-adds the same job IDs, which BullMQ ignores.
    adding.catch(() => undefined);
    const timer = new AbortController();
    const timeout = sleep(this.options.addTimeoutMs, undefined, { signal: timer.signal }).then(
      () => {
        throw new Error(
          `Redis did not take the outbox jobs within ${String(this.options.addTimeoutMs)} ms`,
        );
      },
    );
    // Aborting the timer rejects `timeout`; without a handler that would be unhandled.
    timeout.catch(() => undefined);
    try {
      await Promise.race([adding, timeout]);
    } finally {
      timer.abort();
    }
  }

  private async loop(): Promise<void> {
    while (!this.isStopping()) {
      let published = 0;
      try {
        published = await this.publishBatch();
      } catch (error) {
        this.logFailure(error);
      }
      await this.maybeCheckBacklog();
      // A full batch means more may be waiting: go again at once.
      if (published < this.options.batchSize && !this.isStopping()) {
        await sleep(this.options.pollMs);
      }
    }
  }

  /** `stop()` sets the flag while a pass is awaited; a method keeps TS from assuming it unchanged. */
  private isStopping(): boolean {
    return this.stopping;
  }

  private async maybeCheckBacklog(): Promise<void> {
    const now = Date.now();
    if (now - this.lastBacklogCheck < LOG_INTERVAL_MS) return;
    this.lastBacklogCheck = now;
    try {
      await this.checkBacklog();
    } catch (error) {
      this.logFailure(error);
    }
  }

  private logFailure(error: unknown): void {
    const now = Date.now();
    if (now - this.lastFailureLog < LOG_INTERVAL_MS) return;
    this.lastFailureLog = now;
    this.logger.warn(
      { err: error },
      'Outbox relay pass failed; retrying (repeats logged once a minute)',
    );
  }
}
