import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { jobFailed } from '../platform/queue/queue.events.js';
import type { JobFailedPayload } from '../platform/queue/queue.events.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { StaffAlerts } from './staff-alerts.service.js';

/** One alert per job type per hour: an outage fails many jobs, and one email says enough. */
const ALERT_EVERY_S = 60 * 60;

/**
 * Jobs whose work a scheduled one takes over, which tells staff itself: receipts still missing come
 * in one email every morning, with the order numbers (`fiscal_receipt.overdue`, #472). A waybill
 * is tried on for a day, then `shipment.failed` names its order (#470 S1, #477).
 */
const REPORTED_ELSEWHERE: ReadonlySet<string> = new Set([
  'fiscalization.issue_sale_receipt',
  'fiscalization.issue_excess_sale_receipt',
  'fiscalization.issue_return_receipt',
  'shipping.create_waybill',
]);

/** Staff alert for a job that ran out of retries (#295): a refund or a receipt draft, say. */
@Injectable()
export class JobFailedAlertJob implements JobHandler<EventEnvelope<JobFailedPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_job_failed';
  readonly consumes = jobFailed;
  readonly schema = envelopeSchema(jobFailed);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
  ) {}

  async handle(data: EventEnvelope<JobFailedPayload>): Promise<void> {
    const failure = data.payload;
    if (REPORTED_ELSEWHERE.has(failure.jobName)) return;
    // `alert:job-failed:{name}` (CLAUDE.md key naming), with a TTL. Without Redis, alert anyway.
    const key = `alert:job-failed:${failure.jobName}`;
    const mayAlert = await this.redis
      .set(key, data.eventId, { condition: 'NX', expiration: { type: 'EX', value: ALERT_EVERY_S } })
      .then(async (answer) => {
        if (answer === 'OK') return true;
        // Our own key: an earlier try set it, but its email failed (#423 M1). `send` never sends
        // one event's email twice. No key: it expired just now.
        const holder = await this.redis.get(key);
        return holder === null || holder === data.eventId;
      })
      .catch(() => true);
    if (!mayAlert) return;
    await this.alerts.send(data.eventId, null, {
      title: 'Фонова задача не виконалася',
      facts: [
        ['Задача', failure.jobName],
        ['Черга', failure.queue],
        ['Спроб', String(failure.attempts)],
        ['Помилка', failure.errorClass],
        ...(failure.jobId === null ? [] : ([['ID задачі', failure.jobId]] as const)),
      ],
      action:
        'Задача більше не повторюватиметься. Перевірте логи за ID задачі; інструкція: docs/runbooks/money-problems.md. Наступна така задача протягом години окремого листа не надішле.',
    });
  }
}
