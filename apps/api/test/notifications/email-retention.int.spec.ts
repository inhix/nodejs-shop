import { randomUUID } from 'node:crypto';

import { asc, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  EMAIL_RETENTION_BATCH,
  EmailRetentionJob,
} from '../../src/notifications/email-retention.job.js';
import {
  EMAIL_RETENTION_MS,
  EmailService,
  GIVE_UP_AFTER_MS,
  recipientHash,
  SEND_LEASE_MS,
} from '../../src/notifications/email.service.js';
import { emailMessages } from '../../src/notifications/notifications.schema.js';
import type { EmailStatus } from '../../src/notifications/notifications.schema.js';
import { OUTBOX_RETENTION_MS } from '../../src/platform/outbox/outbox-retention.job.js';
import { DEFAULT_JOB_OPTIONS } from '../../src/platform/queue/queues.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

describe('deleting old email records (#476 U10; real Postgres)', () => {
  let database: MigratedDatabase;
  let job: EmailRetentionJob;

  beforeAll(async () => {
    database = await createTestDatabase();
    // Email is off here: old records go all the same.
    job = new EmailRetentionJob(new EmailService(database.db, undefined, undefined, TEST_FRAMES));
  });

  afterEach(async () => {
    await database.db.delete(emailMessages);
  });

  afterAll(async () => {
    await database.stop();
  });

  /** An email first tried `ageMs` ago; `claimedMs`: a run took it that long ago. */
  function email(name: string, ageMs: number, status: EmailStatus, claimedMs?: number) {
    const ago = (ms: number) => sql`now() - ${ms} * interval '1 millisecond'`;
    return {
      id: sql`uuidv7(${-ageMs} * interval '1 millisecond')`,
      dedupKey: `${randomUUID()}.${name}`,
      template: name,
      locale: 'uk' as const,
      recipientHash: recipientHash('olena@example.com'),
      status,
      sentAt: status === 'sent' ? ago(ageMs) : null,
      createdAt: ago(ageMs),
      updatedAt: ago(claimedMs ?? ageMs),
    };
  }

  async function left(): Promise<string[]> {
    const rows = await database.db
      .select({ name: emailMessages.template })
      .from(emailMessages)
      .orderBy(asc(emailMessages.template));
    return rows.map(({ name }) => name);
  }

  it('deletes them after 90 days, whatever became of the email, and no earlier', async () => {
    const old = 90 * DAY_MS + MINUTE_MS;
    await database.db
      .insert(emailMessages)
      .values([
        email('old_sent', old, 'sent'),
        email('old_failed', old, 'failed'),
        email('old_pending', old, 'pending'),
        email('old_abandoned', old, 'pending', SEND_LEASE_MS + MINUTE_MS),
        email('recent_failed', 90 * DAY_MS - MINUTE_MS, 'failed'),
        email('recent_pending', 90 * DAY_MS - MINUTE_MS, 'pending'),
        email('recent_sent', 90 * DAY_MS - MINUTE_MS, 'sent'),
      ]);

    await job.handle();

    expect(await left()).toEqual(['recent_failed', 'recent_pending', 'recent_sent']);
  });

  it('leaves one that a run is sending from right now, however old', async () => {
    await database.db
      .insert(emailMessages)
      .values(email('being_sent', 91 * DAY_MS, 'pending', MINUTE_MS));

    await job.handle();

    expect(await left()).toEqual(['being_sent']);
  });

  it('goes on until every old one is gone, a batch at a time', async () => {
    const rows = Array.from({ length: EMAIL_RETENTION_BATCH + 1 }, () =>
      email('old', 91 * DAY_MS, 'sent'),
    );
    await database.db.insert(emailMessages).values(rows);

    await job.handle();

    expect(await left()).toEqual([]);
  });

  // Without its record, an email that is tried again goes out a second time.
  it('keeps them longer than anything can still try the email again', () => {
    expect(EMAIL_RETENTION_MS).toBeGreaterThan(GIVE_UP_AFTER_MS);
    expect(EMAIL_RETENTION_MS).toBeGreaterThan(OUTBOX_RETENTION_MS);
    // A failed job can be run again by hand while BullMQ keeps it, and is then kept once more.
    expect(EMAIL_RETENTION_MS).toBeGreaterThan(2 * DEFAULT_JOB_OPTIONS.removeOnFail.age * 1000);
  });
});
