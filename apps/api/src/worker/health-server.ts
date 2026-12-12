import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Logger } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { Pool } from 'pg';

import { probe } from '../health/probe.js';
import type { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { JobRunner } from '../platform/queue/job-runner.js';
import type { RedisClient } from '../redis/redis.module.js';

const CHECK_TIMEOUT_MS = 1_000;

/**
 * Limits for a server only probes should call (#183 I9): a few connections, and requests that
 * must arrive and finish quickly. Keeping the port inside the task is Phase 8's (#183 Q7).
 */
export const HEALTH_SERVER_LIMITS = {
  maxConnections: 16,
  headersTimeoutMs: 5_000,
  requestTimeoutMs: 10_000,
  keepAliveTimeoutMs: 1_000,
} as const;

/** The relay passes about every second; this long without a good one means it is stuck. */
export const RELAY_STALE_AFTER_MS = 2 * 60_000;

type CheckStatus = 'up' | 'down';

export interface WorkerReadiness {
  readonly status: 'ok' | 'unavailable';
  readonly checks: {
    readonly postgres: CheckStatus;
    readonly redis: CheckStatus;
    readonly workers: CheckStatus;
    /** Every schedule the code declares is in Redis (#183 I1). */
    readonly schedules: CheckStatus;
    /** The outbox relay finished a pass in the last `RELAY_STALE_AFTER_MS` (#183 I5). */
    readonly relay: CheckStatus;
  };
}

/**
 * The worker's health endpoints, on a plain HTTP server: the worker serves no API, so it needs
 * neither Fastify nor the API's guards and rate limits. Same paths as the API, so the image's
 * HEALTHCHECK (`/health/live` on `PORT`) works for both processes.
 *
 * - `GET /health/live`: the process is up. No dependencies.
 * - `GET /health/ready`: 200 when Postgres and Redis answer, every queue worker runs, every
 *   schedule is in Redis and the outbox relay made progress lately; 503 otherwise. Unlike the
 *   API, the worker needs Redis: without it no job runs.
 */
export class WorkerHealthServer implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerHealthServer.name);
  private server: Server | undefined;
  /** The check under way: concurrent probes share it, so they never queue on the pool. */
  private pending: Promise<WorkerReadiness> | undefined;

  constructor(
    private readonly probePool: Pool,
    private readonly redis: RedisClient,
    private readonly runner: JobRunner,
    private readonly relay: OutboxRelay,
  ) {}

  readiness(): Promise<WorkerReadiness> {
    this.pending ??= this.check().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async check(): Promise<WorkerReadiness> {
    const [postgres, redis, schedules] = await Promise.all([
      probe(() => this.probePool.query('SELECT 1'), CHECK_TIMEOUT_MS),
      probe(() => this.redis.ping(), CHECK_TIMEOUT_MS),
      probe(async () => {
        const missing = await this.runner.missingSchedules();
        if (missing.length > 0) throw new Error(`Missing schedules: ${missing.join(', ')}`);
      }, CHECK_TIMEOUT_MS),
    ]);
    const workers: CheckStatus = this.runner.isRunning() ? 'up' : 'down';
    const sinceRelay = this.relay.sinceLastSuccessMs();
    const relay: CheckStatus =
      sinceRelay !== undefined && sinceRelay < RELAY_STALE_AFTER_MS ? 'up' : 'down';
    const checks = { postgres, redis, workers, schedules, relay };
    const allUp = Object.values(checks).every((status) => status === 'up');
    return { status: allUp ? 'ok' : 'unavailable', checks };
  }

  /** Listens on `host:port` (port 0 picks a free one) and returns the port it got. */
  async listen(host: string, port: number): Promise<number> {
    const server = createServer((request, response) => {
      const send = (status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (request.method !== 'GET') {
        send(405, { status: 'method_not_allowed' });
      } else if (request.url === '/health/live') {
        send(200, { status: 'ok' });
      } else if (request.url === '/health/ready') {
        this.readiness().then(
          (readiness) => {
            send(readiness.status === 'ok' ? 200 : 503, readiness);
          },
          (error: unknown) => {
            this.logger.error({ err: error }, 'Readiness check failed');
            send(503, { status: 'unavailable' });
          },
        );
      } else {
        send(404, { status: 'not_found' });
      }
    });
    server.maxConnections = HEALTH_SERVER_LIMITS.maxConnections;
    server.headersTimeout = HEALTH_SERVER_LIMITS.headersTimeoutMs;
    server.requestTimeout = HEALTH_SERVER_LIMITS.requestTimeoutMs;
    server.keepAliveTimeout = HEALTH_SERVER_LIMITS.keepAliveTimeoutMs;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    return (server.address() as AddressInfo).port;
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}
