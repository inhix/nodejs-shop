import type { BeforeApplicationShutdown } from '@nestjs/common';

import type { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { JobRunner } from '../platform/queue/job-runner.js';

/** Work to do once the runner's queues exist, e.g. queueing a first sync (#241). */
export type StartupTask = () => Promise<void>;

/**
 * Starts and stops the worker's parts in order. The relay adds jobs through the runner's
 * queues, so it starts after the runner and stops before it. Startup tasks are started after the
 * relay and not awaited; one that fails is the task's own business (it logs), never the worker's. Both stop in
 * `beforeApplicationShutdown`, before the database pools close (`onApplicationShutdown`), so a
 * job or relay pass still running on SIGTERM can finish its queries.
 */
export class WorkerLifecycle implements BeforeApplicationShutdown {
  constructor(
    private readonly runner: JobRunner,
    private readonly relay: OutboxRelay,
    private readonly startupTasks: readonly StartupTask[] = [],
  ) {}

  /** Set when shutdown begins, so a start still waiting for Redis does not start the relay. */
  private stopping = false;

  async start(): Promise<void> {
    await this.runner.start();
    // SIGTERM may have come while the runner waited for its first schedule sync (#198 L8).
    if (this.stopping) return;
    this.relay.start();
    // Not awaited: with Redis down, adding a job waits for it, and the worker must still start.
    for (const task of this.startupTasks) void task().catch(() => undefined);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.relay.stop();
    await this.runner.close();
  }
}
