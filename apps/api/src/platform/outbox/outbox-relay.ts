import { setTimeout as sleep } from 'node:timers/promises';

import { Logger } from '@nestjs/common';
import { and, asc, inArray, isNull, lte, min, or, sql } from 'drizzle-orm';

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
  /** How long a row Redis refused on its own is set aside before it is tried again (#230). */
  readonly refusedRetryMs?: number;
}

/** Exported so a test pins them (#183 TI6). */
export const OUTBOX_RELAY_DEFAULTS = {
  pollMs: 1_000,
  batchSize: 100,
  addTimeoutMs: 5_000,
  stuckAfterMs: 5 * 60_000,
  refusedRetryMs: 5 * 60_000,
} as const;

/** Errors repeat every pass while Redis is down; log them at most this often. */
const LOG_INTERVAL_MS = 60_000;

interface Route {
  readonly queue: QueueName;
  readonly consumer: string;
  /** The handler's own attempts, if it asks for more than the default. */
  readonly attempts?: number;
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
  private lastStuckLog = Number.NEGATIVE_INFINITY;
  private lastSkipLog = Number.NEGATIVE_INFINITY;
  /** An add that outlived its pass's timeout: no new pass adds more until it settles (#183 I3). */
  private pendingAdd: Promise<unknown> | undefined;
  private lastSuccessAt: number | undefined;
  private backlogTimer: NodeJS.Timeout | undefined;
  private checkingBacklog = false;

  constructor(
    private readonly db: Database,
    private readonly runner: JobRunner,
    handlers: readonly JobHandler[],
    options: OutboxRelayOptions = {},
  ) {
    this.options = { ...OUTBOX_RELAY_DEFAULTS, ...options };
    const routes = new Map<string, Route[]>();
    for (const handler of handlers) {
      if (handler.consumes === undefined) continue;
      const list = routes.get(handler.consumes.type) ?? [];
      list.push({
        queue: handler.queue,
        consumer: handler.name,
        ...(handler.attempts !== undefined && { attempts: handler.attempts }),
      });
      routes.set(handler.consumes.type, list);
    }
    this.routes = routes;
  }

  /**
   * Starts polling. Call after the job runner has started (it owns the queues). The backlog
   * check runs on its own timer, so it still fires when a pass hangs (#183 I5).
   */
  start(): void {
    this.stopping = false;
    this.running = this.loop();
    this.backlogTimer = setInterval(() => void this.checkBacklogSafely(), LOG_INTERVAL_MS);
    this.backlogTimer.unref();
    void this.checkBacklogSafely();
  }

  /** Stops polling and waits for a pass in progress; call before the job runner closes. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.backlogTimer);
    await this.running;
  }

  /**
   * How long ago a pass last finished without an error, or undefined before the first one. The
   * worker's readiness check fails when this grows too old (#183 I5).
   */
  sinceLastSuccessMs(): number | undefined {
    return this.lastSuccessAt === undefined ? undefined : Date.now() - this.lastSuccessAt;
  }

  /**
   * One pass: publishes up to a batch of events and returns how many it published. Rows Redis
   * refused on their own are set aside for `refusedRetryMs` in the same commit (#230). Throws if
   * Redis itself did not take the jobs; nothing is marked then.
   */
  async publishBatch(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(outboxEvents)
        .where(
          and(
            isNull(outboxEvents.publishedAt),
            // Rows set aside wait their turn, so newer ones fill the batch (#230).
            or(isNull(outboxEvents.nextAttemptAt), lte(outboxEvents.nextAttemptAt, sql`now()`)),
          ),
        )
        .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id))
        .limit(this.options.batchSize)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return 0;
      const { added, refused } = await this.addJobsIsolated(rows);
      if (added.length > 0) {
        await tx
          .update(outboxEvents)
          .set({ publishedAt: sql`now()` })
          .where(
            inArray(
              outboxEvents.id,
              added.map((row) => row.id),
            ),
          );
      }
      if (refused.length > 0) {
        await tx
          .update(outboxEvents)
          .set({
            nextAttemptAt: sql`now() + ${this.options.refusedRetryMs} * interval '1 millisecond'`,
          })
          .where(
            inArray(
              outboxEvents.id,
              refused.map((row) => row.id),
            ),
          );
      }
      return added.length;
    });
  }

  /**
   * Adds the batch's jobs; if Redis refuses the batch itself (not a timeout, not a lost
   * connection), adds row by row, so a row that can never be added does not block every newer
   * event (#183 I10). Such a row is returned as refused, to be set aside: it is tried again only
   * after `refusedRetryMs`, so even many of them cannot fill every batch (#230). The backlog
   * alarm keeps reporting it. Throws when Redis itself is the problem.
   */
  private async addJobsIsolated(
    rows: readonly OutboxRow[],
  ): Promise<{ added: readonly OutboxRow[]; refused: readonly OutboxRow[] }> {
    try {
      await this.addJobs(rows);
      return { added: rows, refused: [] };
    } catch (error) {
      // Redis slow or gone: trying each row would only queue more. Let the pass fail.
      if (this.redisStruggling()) throw error;
      const added: OutboxRow[] = [];
      const refused: OutboxRow[] = [];
      for (const row of rows) {
        try {
          await this.addJobs([row]);
          added.push(row);
        } catch (rowError) {
          // Not a refusal of this row: Redis went away meanwhile. Leave the rest for later.
          if (this.redisStruggling()) break;
          // Once per set-aside: the row comes back only after `refusedRetryMs` (#230).
          this.logger.error(
            {
              err: rowError,
              eventId: row.id,
              eventType: row.eventType,
              retryInMs: this.options.refusedRetryMs,
            },
            'Outbox event could not be queued; newer events go on without it',
          );
          refused.push(row);
        }
      }
      if (added.length === 0 && refused.length === 0) throw error;
      return { added, refused };
    }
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
      { name: string; data: EventEnvelope<unknown>; opts: { jobId: string; attempts?: number } }[]
    >();
    for (const row of rows) {
      const envelope: EventEnvelope<unknown> = {
        eventId: row.id,
        type: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        occurredAt: row.createdAt.toISOString(),
        payload: row.payload,
        // Only when there is one: a scheduled job's events carry no request (ADR 0018).
        ...(row.requestId !== null && { requestId: row.requestId }),
        ...(row.traceparent !== null && { traceparent: row.traceparent }),
      };
      for (const route of this.routes.get(row.eventType) ?? []) {
        const jobs = byQueue.get(route.queue) ?? [];
        jobs.push({
          name: route.consumer,
          data: envelope,
          opts: {
            jobId: `${row.id}.${route.consumer}`,
            ...(route.attempts !== undefined && { attempts: route.attempts }),
          },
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
    // Until it settles, no pass adds more: the commands wait in the client's offline queue, and
    // more of them would only grow the worker's memory (#183 I3).
    this.pendingAdd = adding.catch(() => undefined);
    void this.pendingAdd.finally(() => {
      this.pendingAdd = undefined;
    });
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
      if (this.pendingAdd !== undefined || !this.runner.queuesReady()) {
        // Redis is down or slow: wait for it rather than lock rows and queue more commands.
        this.logSkip();
      } else {
        try {
          published = await this.publishBatch();
          this.lastSuccessAt = Date.now();
        } catch (error) {
          this.logFailure(error);
        }
      }
      // A full batch means more may be waiting: go again at once.
      if (published < this.options.batchSize && !this.isStopping()) {
        await sleep(this.options.pollMs);
      }
    }
  }

  /** An add still pending, or the queue connection down: Redis, not a row, is the problem. */
  private redisStruggling(): boolean {
    return this.pendingAdd !== undefined || !this.runner.queuesReady();
  }

  /** `stop()` sets the flag while a pass is awaited; a method keeps TS from assuming it unchanged. */
  private isStopping(): boolean {
    return this.stopping;
  }

  /** One backlog check at a time; a hung one (a lost database connection) is not stacked. */
  private async checkBacklogSafely(): Promise<void> {
    if (this.checkingBacklog) return;
    this.checkingBacklog = true;
    try {
      await this.checkBacklog();
    } catch (error) {
      this.logFailure(error);
    } finally {
      this.checkingBacklog = false;
    }
  }

  private logSkip(): void {
    const now = Date.now();
    if (now - this.lastSkipLog < LOG_INTERVAL_MS) return;
    this.lastSkipLog = now;
    this.logger.warn('Outbox relay waits for Redis (repeats logged once a minute)');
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
