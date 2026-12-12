import type { BeforeApplicationShutdown } from '@nestjs/common';

import type { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { JobRunner } from '../platform/queue/job-runner.js';

/**
 * Starts and stops the worker's parts in order. The relay adds jobs through the runner's
 * queues, so it starts after the runner and stops before it. Both stop in
 * `beforeApplicationShutdown`, before the database pools close (`onApplicationShutdown`), so a
 * job or relay pass still running on SIGTERM can finish its queries.
 */
export class WorkerLifecycle implements BeforeApplicationShutdown {
  constructor(
    private readonly runner: JobRunner,
    private readonly relay: OutboxRelay,
  ) {}

  /** Set when shutdown begins, so a start still waiting for Redis does not start the relay. */
  private stopping = false;

  async start(): Promise<void> {
    await this.runner.start();
    // SIGTERM may have come while the runner waited for its first schedule sync (#198 L8).
    if (this.stopping) return;
    this.relay.start();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.relay.stop();
    await this.runner.close();
  }
}
