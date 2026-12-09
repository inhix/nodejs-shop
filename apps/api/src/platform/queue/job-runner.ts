import { Logger } from '@nestjs/common';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import type { DefaultJobOptions, IRedisClient, Job } from 'bullmq';

import type { JobHandler } from './job-handler.js';
import { createQueueRedisClient, queueConnection } from './queue-redis.js';
import type { QueueRedisClient } from './queue-redis.js';
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES, QUEUE_PREFIX } from './queues.js';
import type { QueueName } from './queues.js';

/** Queue and worker errors repeat while Redis is down; log them at most this often. */
const ERROR_LOG_INTERVAL_MS = 60_000;

export interface JobRunnerOptions {
  readonly redisUrl: string;
  /** Tests shorten it; production keeps BullMQ's default (5 s). */
  readonly drainDelaySeconds?: number;
  /** Tests shorten retries; production uses DEFAULT_JOB_OPTIONS (ADR 0018). */
  readonly defaultJobOptions?: DefaultJobOptions;
}

/**
 * Runs the job handlers (ADR 0018): one BullMQ worker per queue that has handlers, and the
 * schedules declared by handlers. Used by the worker process only; the API never runs jobs.
 */
export class JobRunner {
  private readonly logger = new Logger(JobRunner.name);
  private readonly byName: ReadonlyMap<string, JobHandler>;
  private readonly clients: QueueRedisClient[] = [];
  private readonly queues = new Map<QueueName, Queue>();
  private readonly workers: Worker[] = [];
  private lastWorkerError = Number.NEGATIVE_INFINITY;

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

  /** Starts a worker per queue with handlers, then makes Redis's schedules match the code. */
  async start(): Promise<void> {
    for (const name of QUEUE_NAMES) {
      const queue = new Queue(name, {
        connection: this.connection(),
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
    await this.syncSchedules();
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

  private warnRateLimited(error: Error, queue: QueueName, message: string): void {
    const now = Date.now();
    if (now - this.lastWorkerError < ERROR_LOG_INTERVAL_MS) return;
    this.lastWorkerError = now;
    this.logger.warn({ err: error, queue }, `${message} (repeats logged once a minute)`);
  }

  private startWorker(name: QueueName): Worker {
    const worker = new Worker(name, (job: Job) => this.process(job), {
      connection: this.connection(),
      prefix: QUEUE_PREFIX,
      concurrency: 1,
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
    // Neither can succeed on a retry, so fail at once instead of retrying for 20 minutes.
    if (handler === undefined) throw new UnrecoverableError(`No handler for job ${job.name}`);
    const parsed = handler.schema.safeParse(job.data);
    if (!parsed.success) {
      // Paths and codes only: messages can echo the data, which may hold PII.
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
      throw new UnrecoverableError(`Invalid data for job ${job.name}: ${issues.join('; ')}`);
    }
    await handler.handle(parsed.data, { jobId: job.id ?? '', attempt: job.attemptsMade + 1 });
  }

  /** A failed attempt that will be retried is a warning; the last one is an error. */
  private logFailure(queue: QueueName, job: Job | undefined, error: Error): void {
    const attempts = job?.opts.attempts ?? 1;
    const attempt = job?.attemptsMade ?? 0;
    const final = error instanceof UnrecoverableError || attempt >= attempts;
    // No job data: it may hold PII (CLAUDE.md).
    const context = { err: error, queue, job: job?.name, jobId: job?.id, attempt, attempts };
    if (final) this.logger.error(context, 'Job failed; kept as failed for 30 days');
    else this.logger.warn(context, 'Job attempt failed; it will be retried');
  }

  /**
   * Adds or updates a scheduler for every handler with a schedule, and removes schedulers no
   * handler declares any more (a renamed or deleted job), so stale schedules stop firing.
   * Safe with several workers: a scheduler with a given ID exists once.
   */
  private async syncSchedules(): Promise<void> {
    for (const [name, queue] of this.queues) {
      const wanted = [...this.byName.values()].filter(
        (handler) => handler.queue === name && handler.schedule !== undefined,
      );
      const existing = await queue.getJobSchedulers();
      for (const scheduler of existing) {
        if (!wanted.some((handler) => handler.name === scheduler.key)) {
          await queue.removeJobScheduler(scheduler.key);
          this.logger.log({ queue: name, scheduler: scheduler.key }, 'Removed a stale schedule');
        }
      }
      for (const handler of wanted) {
        // Checked by the filter above; TypeScript cannot carry that through.
        if (handler.schedule === undefined) continue;
        await queue.upsertJobScheduler(
          handler.name,
          { every: handler.schedule.everyMs },
          { name: handler.name, data: {}, opts: DEFAULT_JOB_OPTIONS },
        );
      }
    }
  }
}
