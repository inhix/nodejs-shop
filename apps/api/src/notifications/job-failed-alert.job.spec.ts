import { describe, expect, it } from 'vitest';

import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import { jobFailureReporter } from '../platform/queue/job-failure-reporter.js';
import type { JobFailedPayload } from '../platform/queue/queue.events.js';
import type { RedisClient } from '../redis/redis.module.js';
import type { Database } from '../database/drizzle.js';
import type { OutboxService } from '../platform/outbox/outbox.service.js';
import { JobFailedAlertJob } from './job-failed-alert.job.js';
import type { StaffAlerts } from './staff-alerts.service.js';

const failure: JobFailedPayload = {
  queue: 'fiscalization',
  jobName: 'fiscalization.issue_sale_receipt',
  jobId: 'evt-1.fiscalization.issue_sale_receipt',
  attempts: 12,
  errorClass: 'FiscalProviderError',
};

const envelope = (eventId: string): EventEnvelope<JobFailedPayload> => ({
  eventId,
  type: 'job.failed',
  aggregateType: 'job',
  aggregateId: '01a27d00-0000-7000-8000-000000000001',
  occurredAt: new Date().toISOString(),
  payload: failure,
});

/** Redis `SET NX` as the alert job uses it: the first set wins until it expires. */
function fakeRedis(options: { down?: boolean } = {}) {
  const keys = new Map<string, string>();
  const calls: unknown[][] = [];
  const redis = {
    set: (key: string, value: string, flags: unknown) => {
      calls.push([key, value, flags]);
      if (options.down === true) return Promise.reject(new Error('Redis down'));
      if (keys.has(key)) return Promise.resolve(null);
      keys.set(key, value);
      return Promise.resolve('OK');
    },
  } as unknown as RedisClient;
  return { redis, calls };
}

function fakeAlerts() {
  const sent: { eventId: string; title: string; facts: unknown }[] = [];
  const alerts = {
    send: (eventId: string, _orderId: null, alert: { title: string; facts: unknown }) => {
      sent.push({ eventId, title: alert.title, facts: alert.facts });
      return Promise.resolve('sent');
    },
  } as unknown as StaffAlerts;
  return { alerts, sent };
}

describe('job failure alerts (#295)', () => {
  it('alerts staff once per job type per hour, by name and error class', async () => {
    const { redis, calls } = fakeRedis();
    const { alerts, sent } = fakeAlerts();
    const job = new JobFailedAlertJob(alerts, redis);

    await job.handle(envelope('evt-1'));
    await job.handle(envelope('evt-2'));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ eventId: 'evt-1', title: 'Фонова задача не виконалася' });
    expect(JSON.stringify(sent[0]?.facts)).toContain('FiscalProviderError');
    expect(calls[0]).toEqual([
      'alert:job-failed:fiscalization.issue_sale_receipt',
      'evt-1',
      { NX: true, EX: 3600 },
    ]);
  });

  it('alerts anyway while Redis is down', async () => {
    const { redis } = fakeRedis({ down: true });
    const { alerts, sent } = fakeAlerts();

    await new JobFailedAlertJob(alerts, redis).handle(envelope('evt-3'));

    expect(sent).toHaveLength(1);
  });

  it('reports every queue but notifications to the outbox', async () => {
    const written: unknown[] = [];
    const db = {
      transaction: (work: (tx: unknown) => Promise<unknown>) => work('tx'),
    } as unknown as Database;
    const outbox = {
      write: (event: { type: string }, record: { payload: unknown }) => {
        written.push([event.type, record.payload]);
        return Promise.resolve();
      },
    } as unknown as OutboxService;
    const report = jobFailureReporter(db, outbox);

    await report(failure);
    await report({ ...failure, queue: 'notifications', jobName: 'notifications.order_paid' });

    expect(written).toEqual([['job.failed', failure]]);
  });
});
