import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { sessionSchema } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { and, eq } from 'drizzle-orm';
import { PinoLogger } from 'nestjs-pino';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createApp } from '../../src/app.factory.js';
import { AppModule } from '../../src/app.module.js';
import { parseConfig } from '../../src/config/config.js';
import { jobLogContext } from '../../src/logging/job-log-context.js';
import { defineEvent, envelopeSchema } from '../../src/platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { OutboxRelay } from '../../src/platform/outbox/outbox-relay.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import type { JobHandler } from '../../src/platform/queue/job-handler.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { userPasswordResetRequested } from '../../src/users/users.events.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { composeImage } from '../support/images.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PROXY = '127.0.0.1';
const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
/** What the test job writes in turn, to see that the request ID follows the chain. */
const followUp = defineEvent('trace_test.followed_up', z.object({ userId: z.uuid() }).strict());

interface LogLine {
  readonly msg?: string;
  readonly job?: string;
  readonly jobId?: string;
  readonly requestId?: string;
  readonly traceparent?: string;
}

describe('the request ID in outbox events and job logs (real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let runner: JobRunner;
  let relay: OutboxRelay;
  const lines: LogLine[] = [];

  /** Logs from inside the job, and writes the next event in the chain. */
  const resetConsumer: JobHandler<EventEnvelope<{ userId: string }>> = {
    queue: 'notifications',
    name: 'trace_test.on_reset',
    consumes: userPasswordResetRequested,
    schema: envelopeSchema(userPasswordResetRequested),
    async handle(data) {
      new Logger('TraceTest').log('Reset job ran');
      await database.db.transaction((tx) =>
        app.get(OutboxService).write(
          followUp,
          {
            aggregateType: 'user',
            aggregateId: data.payload.userId,
            payload: { userId: data.payload.userId },
          },
          tx,
        ),
      );
    },
  };
  /** A job no request started, like a scheduled one. */
  const plainJob: JobHandler<Record<string, never>> = {
    queue: 'notifications',
    name: 'trace_test.plain',
    schema: z.object({}).strict(),
    handle() {
      new Logger('TraceTest').log('Plain job ran');
      return Promise.resolve();
    },
  };

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      startMigratedDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    hibp = startHibpMock();
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: database.url,
      REDIS_URL: redis.getConnectionUrl(),
      TRUST_PROXY: PROXY,
    });
    const destination = {
      write: (line: string) => {
        lines.push(JSON.parse(line) as LogLine);
      },
    };
    app = await createApp(config, AppModule.forRoot(config, destination));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // The worker's wiring (worker.module.ts), on this process's one pino root logger.
    runner = new JobRunner([resetConsumer, plainJob], {
      redisUrl: redis.getConnectionUrl(),
      drainDelaySeconds: 1,
      logContext: jobLogContext(await app.resolve(PinoLogger)),
    });
    await runner.start();
    relay = new OutboxRelay(database.db, runner, [resetConsumer]);
  });

  afterAll(async () => {
    await runner.close();
    await app.close();
    hibp.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  async function register(): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: '10.30.0.1',
      payload: {
        email: `trace-${randomUUID()}@example.com`,
        password: 'correct horse battery staple 42',
        firstName: 'Олена',
        lastName: 'Коваль',
      },
    });
    expect(response.statusCode).toBe(201);
    return sessionSchema.parse(response.json()).user.email;
  }

  function eventsOf(type: string) {
    return database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, type))
      .orderBy(outboxEvents.createdAt);
  }

  it('records the request ID and traceparent from a trusted proxy, and the job logs them', async () => {
    const email = await register();
    const requestId = `req-${randomUUID()}`;

    const response = await app.inject({
      method: 'POST',
      url: '/auth/password-reset/request',
      remoteAddress: PROXY,
      headers: { 'x-request-id': requestId, traceparent: TRACEPARENT },
      payload: { email },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['x-request-id']).toBe(requestId);
    const [event] = await database.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.eventType, userPasswordResetRequested.type),
          eq(outboxEvents.requestId, requestId),
        ),
      );
    expect(event?.traceparent).toBe(TRACEPARENT);

    await relay.publishBatch();

    // The job's own log line carries the request it came from.
    await expect
      .poll(() => lines.find((line) => line.msg === 'Reset job ran'), { timeout: 10_000 })
      .toMatchObject({
        requestId,
        traceparent: TRACEPARENT,
        job: 'trace_test.on_reset',
        jobId: `${event?.id ?? ''}.trace_test.on_reset`,
      });
    // And so does the event the job wrote in turn.
    await expect
      .poll(async () => (await eventsOf(followUp.type)).map((row) => row.requestId), {
        timeout: 10_000,
      })
      .toEqual([requestId]);
    const [next] = await eventsOf(followUp.type);
    expect(next?.traceparent).toBe(TRACEPARENT);
  });

  it('keeps the API its own ID and no traceparent for a request not from a trusted proxy', async () => {
    const email = await register();

    const response = await app.inject({
      method: 'POST',
      url: '/auth/password-reset/request',
      remoteAddress: '203.0.113.7',
      headers: { 'x-request-id': 'chosen-by-the-client', traceparent: TRACEPARENT },
      payload: { email },
    });

    expect(response.statusCode).toBe(204);
    const generated = response.headers['x-request-id'];
    expect(generated).not.toBe('chosen-by-the-client');
    const [event] = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.requestId, String(generated)));
    expect(event).toMatchObject({ eventType: userPasswordResetRequested.type, traceparent: null });
  });

  it('writes events without a request ID outside a request, and a plain job logs none', async () => {
    const userId = randomUUID();
    await database.db.transaction((tx) =>
      app
        .get(OutboxService)
        .write(followUp, { aggregateType: 'user', aggregateId: userId, payload: { userId } }, tx),
    );
    const [event] = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, userId));
    expect(event).toMatchObject({ requestId: null, traceparent: null });

    await runner.queue('notifications').add('trace_test.plain', {});

    await expect
      .poll(() => lines.find((line) => line.msg === 'Plain job ran'), { timeout: 10_000 })
      .toMatchObject({ job: 'trace_test.plain' });
    const plain = lines.find((line) => line.msg === 'Plain job ran');
    expect(plain).not.toHaveProperty('requestId');
    expect(plain).not.toHaveProperty('traceparent');
  });
});
