import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { EmailSendError } from './email-sender.js';
import { EmailService } from './email.service.js';
import type { WaitingEmail } from './email.service.js';

/** Injection token: every job that sends an email because of an event. */
export const EMAIL_JOBS = Symbol('EMAIL_JOBS');

const HOUR_MS = 60 * 60 * 1000;

/**
 * Unsent emails in a row after which a run stops: SES or the account is the problem, and each
 * further try could wait 10 seconds. More than one, so an email that alone fails blocks nobody.
 */
export const STOP_AFTER_FAILURES = 5;

/**
 * Sends the emails whose own job ran out of retries (#476 U2, ADR 0023), hourly for 3 days. No
 * content is stored: the email's dedup key names its event, still in the outbox, and the job
 * that consumes the event builds the email again from today's data, with a fresh link if it has
 * one. That job sends nothing when the email is no longer true or useful; it is then closed.
 */
@Injectable()
export class LateEmailsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.send_late_emails';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: HOUR_MS };

  private readonly logger = new Logger(LateEmailsJob.name);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(EMAIL_JOBS) private readonly jobs: readonly JobHandler[],
  ) {}

  async handle(): Promise<void> {
    // Email is off: nothing can be sent, and nothing is outdated because of it.
    if (this.emails.storefrontUrl === undefined) return;
    const givenUp = await this.emails.giveUp();
    if (givenUp > 0) this.logger.error({ emails: givenUp }, 'Emails not sent within 3 days');

    const waiting = await this.emails.waiting();
    let failuresInARow = 0;
    for (const email of waiting) {
      try {
        await this.sendAgain(email);
        failuresInARow = 0;
      } catch (error) {
        // One email's own trouble (e.g. its data is gone) says nothing about the others.
        this.logger.warn({ err: error, emailId: email.id }, 'Late email not sent');
        if (error instanceof EmailSendError) failuresInARow += 1;
        if (failuresInARow < STOP_AFTER_FAILURES) continue;
        this.logger.error({ waiting: waiting.length }, 'Email is still failing; trying in an hour');
        return;
      }
    }
  }

  private async sendAgain(email: WaitingEmail): Promise<void> {
    // `{eventId}.{template}`
    const eventId = z.uuid().parse(email.dedupKey.split('.')[0]);
    const event = await this.outbox.find(eventId);
    const jobs = this.jobs.filter((job) => job.consumes?.type === event?.type);
    if (event === undefined || jobs.length === 0) throw new Error(`No event or job for ${eventId}`);
    // `sendOnce` keeps every one of them to its own email, once.
    for (const job of jobs) await job.handle(job.schema.parse(event), { jobId: '', attempt: 1 });
    // Still pending after that: the job saw no reason to send it any more.
    await this.emails.closeOutdated(email.id);
  }
}
