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
  jobName: 'fiscalization.record_cod_receipt',
  jobId: 'evt-1.fiscalization.record_cod_receipt',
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
    get: (key: string) => Promise.resolve(keys.get(key) ?? null),
  } as unknown as RedisClient;
  return { redis, calls };
}

function fakeAlerts(options: { failures?: number } = {}) {
  const sent: { eventId: string; title: string; facts: unknown }[] = [];
  let failures = options.failures ?? 0;
  const alerts = {
    send: (eventId: string, _orderId: null, alert: { title: string; facts: unknown }) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('Mail service down'));
      }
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
      'alert:job-failed:fiscalization.record_cod_receipt',
      'evt-1',
      { condition: 'NX', expiration: { type: 'EX', value: 3600 } },
    ]);
  });

  it.each([
    'fiscalization.issue_sale_receipt',
    'fiscalization.issue_excess_sale_receipt',
    'fiscalization.issue_return_receipt',
    'shipping.create_waybill',
  ])('leaves %s to the alert that names the order (#472, #477)', async (jobName) => {
    const { redis } = fakeRedis();
    const { alerts, sent } = fakeAlerts();
    const event = envelope('evt-1');

    await new JobFailedAlertJob(alerts, redis).handle({
      ...event,
      payload: { ...failure, jobName },
    });

    expect(sent).toEqual([]);
  });

  it.each(['shipping.retry_waybills', 'shipping.track_parcels', 'payments.refund'])(
    'still alerts for %s',
    async (jobName) => {
      const { redis } = fakeRedis();
      const { alerts, sent } = fakeAlerts();
      const event = envelope('evt-1');

      await new JobFailedAlertJob(alerts, redis).handle({
        ...event,
        payload: { ...failure, jobName },
      });

      expect(sent).toHaveLength(1);
    },
  );

  it('sends the alert on a retry when the first send failed (#423 M1)', async () => {
    const { redis } = fakeRedis();
    const { alerts, sent } = fakeAlerts({ failures: 1 });
    const job = new JobFailedAlertJob(alerts, redis);

    await expect(job.handle(envelope('evt-1'))).rejects.toThrow('Mail service down');
    // Another failure of that job type meanwhile: the first event's alert is still on its way.
    await job.handle(envelope('evt-2'));
    await job.handle(envelope('evt-1'));

    expect(sent.map((alert) => alert.eventId)).toEqual(['evt-1']);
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
