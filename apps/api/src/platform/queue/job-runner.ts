import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { Logger } from '@nestjs/common';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import type {
  DefaultJobOptions,
  IRedisClient,
  Job,
  JobSchedulerJson,
  JobsOptions,
  RepeatOptions,
} from 'bullmq';

import type { JobHandler, JobSchedule } from './job-handler.js';
import { withoutQueryValues } from '../../logging/error-serializer.js';
import { runWithTrace, traceFrom } from '../trace-context.js';
import { createQueueRedisClient, queueConnection } from './queue-redis.js';
import type { QueueRedisClient } from './queue-redis.js';
import type { JobFailedPayload } from './queue.events.js';
import { DEFAULT_JOB_OPTIONS, QUEUE_CONCURRENCY, QUEUE_NAMES, QUEUE_PREFIX } from './queues.js';
import type { QueueName } from './queues.js';

/** Queue and worker errors repeat while Redis is down; log them at most this often. */
const ERROR_LOG_INTERVAL_MS = 60_000;

/**
 * Names of scheduled jobs that were renamed or removed. Every worker removes their schedules,
 * at start and on its periodic check, so one an older worker restored during a rolling deploy
 * does not outlive it (#200). Add the old name here in the same PR that renames or removes a
 * scheduled job; it can go once no worker of that version can run any more.
 */
export const RETIRED_SCHEDULES: ReadonlySet<string> = new Set<string>([]);

/** How long `start()` waits for the first schedule sync before leaving it to the keeper. */
const DEFAULT_FIRST_SYNC_TIMEOUT_MS = 5_000;

const DEFAULT_SCHEDULE_CHECK_MS = 5 * 60_000;
const DEFAULT_SCHEDULE_RETRY_MS = 5_000;

export interface JobRunnerOptions {
  readonly redisUrl: string;
  /** Tests shorten it; production keeps BullMQ's default (5 s). */
  readonly drainDelaySeconds?: number;
  /** Tests shorten retries; production uses DEFAULT_JOB_OPTIONS (ADR 0018). */
  readonly defaultJobOptions?: DefaultJobOptions;
  /** How often the running worker puts back schedules Redis lost (#183 I1). Default 5 min. */
  readonly scheduleCheckMs?: number;
  /** How soon to try again while Redis cannot take the schedules (#183 I6). Default 5 s. */
  readonly scheduleRetryMs?: number;
  /** How long `start()` waits for the first sync (#183 I6). Default 5 s; tests shorten it. */
  readonly firstSyncTimeoutMs?: number;
  /** Scheduled job names to remove wherever found; tests pass their own. */
  readonly retiredSchedules?: ReadonlySet<string>;
  /**
   * Runs a job with these fields bound to every log line it writes (the job's name and ID, and
   * the request ID behind it). The worker binds them to a pino child logger (`jobLogContext`);
   * without it, jobs log unbound.
   */
  readonly logContext?: JobLogContext;
  /**
   * Told about a job that ran out of retries (#295), e.g. to alert staff. Errors it throws are
   * logged and never affect the job. Names and counts only: never the job's data.
   */
  readonly onFinalFailure?: (failure: JobFailedPayload) => Promise<void>;
}

export type JobLogContext = <T>(bindings: Readonly<Record<string, unknown>>, fn: () => T) => T;

/**
 * Runs the job handlers (ADR 0018): one BullMQ worker per queue that has handlers, and the
 * schedules declared by handlers. Used by the worker process only; the API never runs jobs.
 */
export class JobRunner {
  private readonly logger = new Logger(JobRunner.name);
  private readonly byName: ReadonlyMap<string, JobHandler>;
  private readonly clients: QueueRedisClient[] = [];
  /** The queues' own clients (not the workers'): adding jobs needs these connected. */
  private readonly queueClients: QueueRedisClient[] = [];
  private readonly queues = new Map<QueueName, Queue>();
  private readonly workers: Worker[] = [];
  private readonly lastWorkerError = new Map<string, number>();
  private lastScheduleWarning = Number.NEGATIVE_INFINITY;
  /** Set once a sync has put every schedule in place; later checks only restore missing ones. */
  private scheduled = false;
  /** The last sync failed: try again after `scheduleRetryMs`, not `scheduleCheckMs` (#198 L6). */
  private lastSyncFailed = false;
  private syncing: Promise<void> | undefined;
  private keeper: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    handlers: readonly JobHandler[],
    private readonly options: JobRunnerOptions,
  ) {
    const byName = new Map<string, JobHandler>();
    for (const handler of handlers) {
      if (byName.has(handler.name)) throw new Error(`Two job handlers are named ${handler.name}`);
      // Names end up in job IDs (`{eventId}.{name}`), and BullMQ rejects IDs with a `:`.
      if (handler.name.includes(':'))
        throw new Error(`Job names cannot contain ":": ${handler.name}`);
      byName.set(handler.name, handler);
    }
    this.byName = byName;
  }

  /**
   * Starts a worker per queue with handlers, then makes Redis's schedules match the code. Waits
   * for that at most `firstSyncTimeoutMs`: with Redis down it logs why and returns, and a
   * keeper keeps trying (#183 I6). The keeper then checks every `scheduleCheckMs` and puts back
   * schedules Redis lost, e.g. after a restart without persistence (#183 I1).
   */
  async start(): Promise<void> {
    this.closed = false;
    for (const name of QUEUE_NAMES) {
      const client = createQueueRedisClient(this.options.redisUrl);
      this.clients.push(client);
      this.queueClients.push(client);
      const queue = new Queue(name, {
        connection: queueConnection(client),
        prefix: QUEUE_PREFIX,
        defaultJobOptions: this.options.defaultJobOptions ?? DEFAULT_JOB_OPTIONS,
      });
      queue.on('error', (error) => {
        this.warnRateLimited(error, name, 'Queue error');
      });
      this.queues.set(name, queue);
    }
    const queuesWithHandlers = new Set([...this.byName.values()].map((handler) => handler.queue));
    for (const name of queuesWithHandlers) this.workers.push(this.startWorker(name));
    const first = this.trySync();
    const gaveUp = await Promise.race([
      first.then(() => false),
      sleep(this.options.firstSyncTimeoutMs ?? DEFAULT_FIRST_SYNC_TIMEOUT_MS, true, { ref: false }),
    ]);
    if (gaveUp) this.warnSchedules('Redis did not answer; the schedules are set up once it does');
    this.keepSchedules(first);
  }

  /** True while the queues' Redis connections are up, so an add would be sent at once. */
  queuesReady(): boolean {
    return this.queueClients.length > 0 && this.queueClients.every((client) => client.isReady);
  }

  /**
   * The schedules the code declares that Redis does not hold (the readiness check, #183 I1).
   * Rejects when Redis does not answer.
   */
  async missingSchedules(): Promise<string[]> {
    // While Redis is down a command would wait in the client's offline queue, and every
    // readiness probe would add one (#198 L7): fail at once instead.
    if (!this.queuesReady()) throw new Error('Queue Redis is not connected');
    const missing: string[] = [];
    for (const [name, queue] of this.queues) {
      const present = new Set((await queue.getJobSchedulers()).map((scheduler) => scheduler.key));
      for (const handler of this.scheduledHandlers(name)) {
        if (!present.has(handler.name)) missing.push(handler.name);
      }
    }
    return missing;
  }

  /** True while every worker is running; the worker's readiness check uses it. */
  isRunning(): boolean {
    return this.workers.length > 0 && this.workers.every((worker) => worker.isRunning());
  }

  /** The queue, for adding jobs (tests; the outbox relay in 3d). Only after `start()`. */
  queue(name: QueueName): Queue {
    const queue = this.queues.get(name);
    if (queue === undefined) throw new Error(`Queue ${name} is not open; call start() first`);
    return queue;
  }

  /**
   * Waits for running jobs to finish, then closes every connection. BullMQ's `close()` stops
   * taking new jobs first, so a SIGTERM never cuts a job off halfway.
   */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.keeper);
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    // BullMQ has quit what it could. destroy(), not close(): close() waits for queued commands,
    // which never finish while Redis is down, and would hold up the shutdown.
    for (const client of this.clients) {
      if (client.isOpen) client.destroy();
    }
  }

  /** A fresh client per queue and worker, wrapped so its errors never go unhandled. */
  private connection(): IRedisClient {
    const client = createQueueRedisClient(this.options.redisUrl);
    this.clients.push(client);
    return queueConnection(client);
  }

  /**
   * One sync, unless one is still running (a first sync left waiting for Redis). Resolves either
   * way; a failure is logged, and the keeper tries again.
   */
  private trySync(): Promise<void> {
    if (this.syncing !== undefined) return this.syncing;
    const sync = this.syncSchedules(this.scheduled ? 'missing' : 'all')
      .then(() => {
        this.scheduled = true;
        this.lastSyncFailed = false;
      })
      .catch((error: unknown) => {
        this.lastSyncFailed = true;
        this.warnSchedules('Could not set up the schedules; trying again', error);
      })
      .finally(() => {
        this.syncing = undefined;
      });
    this.syncing = sync;
    return sync;
  }

  /**
   * Checks again after `scheduleCheckMs` once the schedules are in place, or after
   * `scheduleRetryMs` while they are not. While Redis is down it waits without sending
   * commands, so nothing piles up in the client's offline queue.
   */
  private keepSchedules(previous: Promise<void>): void {
    const next = async (): Promise<void> => {
      if (this.isClosed()) return;
      if (this.syncing === undefined && this.queuesReady()) await this.trySync();
      else if (!this.queuesReady()) this.warnSchedules('Waiting for Redis to check the schedules');
      // `close()` may have run while the sync was awaited.
      if (!this.isClosed()) this.schedule(next);
    };
    void previous.then(() => {
      if (!this.closed) this.schedule(next);
    });
  }

  /** A method, so TypeScript does not assume `closed` unchanged across an await. */
  private isClosed(): boolean {
    return this.closed;
  }

  private schedule(next: () => Promise<void>): void {
    const delay =
      this.scheduled && !this.lastSyncFailed
        ? (this.options.scheduleCheckMs ?? DEFAULT_SCHEDULE_CHECK_MS)
        : (this.options.scheduleRetryMs ?? DEFAULT_SCHEDULE_RETRY_MS);
    this.keeper = setTimeout(() => void next(), delay);
    this.keeper.unref();
  }

  private warnSchedules(message: string, error?: unknown): void {
    const now = Date.now();
    if (now - this.lastScheduleWarning < ERROR_LOG_INTERVAL_MS) return;
    this.lastScheduleWarning = now;
    this.logger.warn({ err: error }, `${message} (repeats logged once a minute)`);
  }

  private scheduledHandlers(queue: QueueName): JobHandler[] {
    return [...this.byName.values()].filter(
      (handler) => handler.queue === queue && handler.schedule !== undefined,
    );
  }

  /** Once a minute per queue and kind of error, so one never silences another (#183 I8). */
  private warnRateLimited(error: Error, queue: QueueName, message: string): void {
    const now = Date.now();
    const key = `${queue}:${message}`;
    if (now - (this.lastWorkerError.get(key) ?? Number.NEGATIVE_INFINITY) < ERROR_LOG_INTERVAL_MS) {
      return;
    }
    this.lastWorkerError.set(key, now);
    this.logger.warn({ err: error, queue }, `${message} (repeats logged once a minute)`);
  }

  private startWorker(name: QueueName): Worker {
    const worker = new Worker(name, (job: Job) => this.process(job), {
      connection: this.connection(),
      prefix: QUEUE_PREFIX,
      concurrency: QUEUE_CONCURRENCY[name],
      ...(this.options.drainDelaySeconds !== undefined && {
        drainDelay: this.options.drainDelaySeconds,
      }),
    });
    worker.on('failed', (job, error) => {
      this.logFailure(name, job, error);
    });
    // Connection trouble. Without a listener an 'error' event would end the process.
    worker.on('error', (error) => {
      this.warnRateLimited(error, name, 'Worker error');
    });
    return worker;
  }

  /** Finds the handler, validates the data like any external input, and runs it. */
  private async process(job: Job): Promise<void> {
    const handler = this.byName.get(job.name);
    // During a rolling deploy an older worker can take a job a newer version added: a normal
    // error, so the retries (about 21 minutes) reach a worker that has the handler (#183 I2,
    // ADR 0018). A name no version knows still ends as failed, after the retries.
    if (handler === undefined) throw new Error(`No handler for job ${job.name}`);
    const parsed = handler.schema.safeParse(job.data);
    if (!parsed.success) {
      // Paths and codes only: messages can echo the data, which may hold PII.
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
      throw new UnrecoverableError(`Invalid data for job ${job.name}: ${issues.join('; ')}`);
    }
    // The request behind an event's job, if any (ADR 0018): its logs carry the request's ID, and
    // events it writes keep it. Scheduled jobs carry none.
    const trace = traceFrom(job.data);
    const run = (): Promise<void> =>
      handler.handle(parsed.data, {
        jobId: job.id ?? '',
        attempt: job.attemptsMade + 1,
        // The time BullMQ planned this run for; it sets it for cron patterns only.
        ...(job.opts.prevMillis !== undefined && { dueAt: new Date(job.opts.prevMillis) }),
      });
    const bindings = { job: job.name, jobId: job.id, ...trace };
    const inLogContext = this.options.logContext ?? ((_bindings, fn) => fn());
    try {
      await inLogContext(bindings, () => (trace === undefined ? run() : runWithTrace(trace, run)));
    } catch (error) {
      // BullMQ keeps a failed job's message and stack for 30 days in Redis: the same cleaning as
      // the logs, so query values (personal data in Phase 4) never land there (#183 I4). The
      // copy keeps its class, so an UnrecoverableError stays one.
      throw withoutQueryValues(error);
    }
  }

  private retired(): ReadonlySet<string> {
    return this.options.retiredSchedules ?? RETIRED_SCHEDULES;
  }

  /** A failed attempt that will be retried is a warning; the last one is an error. */
  private logFailure(queue: QueueName, job: Job | undefined, error: Error): void {
    const attempts = job?.opts.attempts ?? 1;
    const attempt = job?.attemptsMade ?? 0;
    const final = isFinalFailure(job, error);
    // No job data: it may hold PII (CLAUDE.md).
    // The request ID too: the 'failed' event fires outside the job's own log context.
    const requestId = traceFrom(job?.data)?.requestId;
    const context = {
      err: error,
      queue,
      job: job?.name,
      jobId: job?.id,
      attempt,
      attempts,
      ...(requestId !== undefined && { requestId }),
    };
    if (!final) {
      this.logger.warn(context, 'Job attempt failed; it will be retried');
      return;
    }
    this.logger.error(context, 'Job failed; kept as failed for 30 days');
    const report = this.options.onFinalFailure;
    if (report === undefined) return;
    report({
      queue,
      jobName: (job?.name ?? 'unknown').slice(0, 100),
      jobId: job?.id === undefined ? null : job.id.slice(0, 200),
      attempts: Math.max(1, attempt),
      errorClass: error.name.slice(0, 100),
    }).catch((reportError: unknown) => {
      this.logger.error({ err: reportError, job: job?.name }, 'Could not report a failed job');
    });
  }

  /**
   * Adds a scheduler for every handler with a schedule, updates one that changed, and removes
   * schedulers no handler declares any more (a renamed or deleted job), so stale schedules stop
   * firing. One already as declared is left alone: an upsert removes its waiting run and plans the
   * next from now, so a daily run overdue at the start would be lost, not late (#581).
   * Safe with several workers: a scheduler with a given ID exists once. `missing`: the periodic
   * check, which only puts back what is missing. It never removes a schedule it does not know:
   * during a rolling deploy that schedule belongs to the other version (#198 L1).
   */
  private async syncSchedules(mode: 'all' | 'missing'): Promise<void> {
    for (const [name, queue] of this.queues) {
      const wanted = this.scheduledHandlers(name);
      const existing = await queue.getJobSchedulers();
      for (const scheduler of existing) {
        const unknown = !wanted.some((handler) => handler.name === scheduler.key);
        // At start, everything this version does not declare goes. The periodic check removes
        // only names listed as retired: any other unknown one belongs to another version during a
        // rolling deploy (#198 L1), but a retired one an older worker put back must go (#200).
        if (unknown && (mode === 'all' || this.retired().has(scheduler.key))) {
          await queue.removeJobScheduler(scheduler.key);
          this.logger.log({ queue: name, scheduler: scheduler.key }, 'Removed a stale schedule');
        }
      }
      const present = new Map(existing.map((scheduler) => [scheduler.key, scheduler]));
      for (const handler of wanted) {
        // Checked by the filter above; TypeScript cannot carry that through.
        if (handler.schedule === undefined) continue;
        const current = present.get(handler.name);
        if (mode === 'missing' && current !== undefined) continue;
        const repeat = repeatOptions(handler.schedule);
        const opts: JobsOptions = {
          // The runner's job options, like any job it adds (#183 I12).
          ...(this.options.defaultJobOptions ?? DEFAULT_JOB_OPTIONS),
          // A handler's own attempts, as for the jobs the relay adds (#261).
          ...(handler.attempts !== undefined && { attempts: handler.attempts }),
        };
        if (
          current !== undefined &&
          isAsDeclared(current, repeat, opts) &&
          (await hasNextRun(queue, current))
        ) {
          continue;
        }
        if (mode === 'missing') {
          this.logger.warn({ queue: name, scheduler: handler.name }, 'Restored a lost schedule');
        }
        await queue.upsertJobScheduler(handler.name, repeat, {
          name: handler.name,
          data: {},
          opts,
        });
      }
    }
  }
}

/** BullMQ's repeat options for a schedule: `every` milliseconds, or a cron `pattern` in `tz`. */
export function repeatOptions(schedule: JobSchedule): RepeatOptions {
  return 'everyMs' in schedule
    ? { every: schedule.everyMs }
    : { pattern: schedule.pattern, tz: schedule.tz };
}

/** Whether a scheduler in Redis has the timing and job options the code declares. */
function isAsDeclared(
  scheduler: JobSchedulerJson,
  repeat: RepeatOptions,
  opts: JobsOptions,
): boolean {
  return (
    scheduler.pattern === repeat.pattern &&
    scheduler.tz === repeat.tz &&
    scheduler.every === repeat.every &&
    isDeepStrictEqual(scheduler.template?.opts, opts)
  );
}

/**
 * Whether the run a scheduler planned is still there to do. Each run plans the next one when it
 * starts, so a scheduler whose run is gone or already finished would never fire again.
 */
async function hasNextRun(queue: Queue, { key, next }: JobSchedulerJson): Promise<boolean> {
  if (next === undefined) return false;
  const job: Job | undefined = await queue.getJob(`repeat:${key}:${String(next)}`);
  return job !== undefined && job.finishedOn === undefined;
}

/**
 * Whether a failed job is done for good: unrecoverable, out of attempts, or finished. BullMQ
 * sets `finishedOn` only when the job will not run again, which also covers one that stalled
 * too often, whatever its attempts say (#183 I8).
 */
export function isFinalFailure(
  job: Pick<Job, 'opts' | 'attemptsMade' | 'finishedOn'> | undefined,
  error: Error,
): boolean {
  if (error instanceof UnrecoverableError) return true;
  if (job === undefined) return true;
  return job.attemptsMade >= (job.opts.attempts ?? 1) || job.finishedOn !== undefined;
}
