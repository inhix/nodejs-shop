import { randomUUID } from 'node:crypto';

import type { Database } from '../../database/drizzle.js';
import type { OutboxService } from '../outbox/outbox.service.js';
import { jobFailed } from './queue.events.js';
import type { JobFailedPayload } from './queue.events.js';

/**
 * Turns a job that ran out of retries into a `job.failed` event, so notifications alerts staff
 * (#295). Not for the notifications queue itself: if email is failing, an alert email would fail
 * too, and the error log line is the signal.
 */
export function jobFailureReporter(
  db: Database,
  outbox: OutboxService,
): (failure: JobFailedPayload) => Promise<void> {
  return async (failure) => {
    if (failure.queue === 'notifications') return;
    await db.transaction((tx) =>
      outbox.write(
        jobFailed,
        // Each failure is its own record; the job ID is not a UUID.
        { aggregateType: 'job', aggregateId: randomUUID(), payload: failure },
        tx,
      ),
    );
  };
}
