import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, eq, or, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { EMAIL_SENDER, EmailSendError } from './email-sender.js';
import type { EmailSender } from './email-sender.js';
import { emailMessages } from './notifications.schema.js';
import type { RenderedEmail } from './templates/format.js';

/** Who the shop's emails come from (ADR 0023). */
export interface EmailSettings {
  readonly from: { readonly address: string; readonly name: string | null };
  /** The storefront's public address, for links. */
  readonly storefrontUrl: string;
  /** Where staff alerts go; null sends none (#265). */
  readonly staffAlertEmail: string | null;
}

export const EMAIL_SETTINGS = Symbol('EMAIL_SETTINGS');

export type SendOutcome = 'sent' | 'already_sent' | 'failed' | 'not_configured';

export interface EmailToSend {
  /** `{eventId}.{template}`: the same email is sent once, however often the job runs. */
  readonly dedupKey: string;
  readonly template: string;
  readonly locale: Locale;
  /** Never stored or logged; only its hash is. */
  readonly to: string;
  /**
   * Called only when the email is really sent (never for one already sent), so a template can
   * create what it carries, e.g. a verification token, at that moment (#267).
   */
  readonly render: () => RenderedEmail | Promise<RenderedEmail>;
}

/**
 * How long a run that claimed an email keeps it (ADR 0023): longer than rendering and one send
 * (each sender gives up within seconds), so a live run is never overtaken, and short enough
 * that a run which died mid-send leaves the email to a retry a few minutes later.
 */
export const SEND_LEASE_MS = 2 * 60 * 1000;

/** Another run holds the email's claim: this one throws, so the job retries after its backoff. */
export class EmailInProgressError extends Error {
  constructor(emailId: string) {
    super(`Email ${emailId} is being sent by another run`);
    this.name = 'EmailInProgressError';
  }
}

/** A run's hold on an email: the row, and the `updated_at` it set (exact, as text). */
interface Claim {
  readonly id: string;
  readonly claimedAt: string;
}

/** SHA-256 of the lowercased address: lets us find someone's emails without keeping the address. */
export function recipientHash(address: string): string {
  return createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
}

/**
 * Sends an email at most once per dedup key (ADR 0023). Throttling, 5xx and no answer throw, so
 * the job retries; any other refusal is final (`failed`, logged). A run claims the row before
 * sending, so two runs of one job never both send. The only duplicate left is SES taking an
 * email whose answer is then lost (accepted in ADR 0023).
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender | undefined,
    @Inject(EMAIL_SETTINGS) private readonly settings: EmailSettings | undefined,
  ) {}

  /** The storefront's address, for building links; undefined when email is off. */
  get storefrontUrl(): string | undefined {
    return this.settings?.storefrontUrl;
  }

  /** Where staff alerts go; undefined when email or alerts are off. */
  get staffAlertEmail(): string | undefined {
    return this.settings?.staffAlertEmail ?? undefined;
  }

  async sendOnce(email: EmailToSend): Promise<SendOutcome> {
    if (this.sender === undefined || this.settings === undefined) return 'not_configured';
    const hash = recipientHash(email.to);
    await this.db
      .insert(emailMessages)
      .values({
        dedupKey: email.dedupKey,
        template: email.template,
        locale: email.locale,
        recipientHash: hash,
      })
      .onConflictDoNothing();
    const row = await this.claim(email.dedupKey);
    if (row === 'sent') return 'already_sent';
    if (row === 'failed') return 'failed';

    const context = { emailId: row.id, template: email.template, recipientHash: hash };
    try {
      const rendered = await email.render();
      const { messageId } = await this.sender.send({
        from: this.settings.from,
        to: email.to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        tags: { template: email.template },
      });
      await this.db
        .update(emailMessages)
        .set({ status: 'sent', providerMessageId: messageId, sentAt: sql`now()` })
        .where(eq(emailMessages.id, row.id));
      this.logger.log(context, 'Email sent');
      return 'sent';
    } catch (error) {
      if (!(error instanceof EmailSendError) || error.retryable) {
        await this.release(row);
        throw error;
      }
      await this.db
        .update(emailMessages)
        .set({ status: 'failed', failureReason: error.code.slice(0, 200) })
        .where(eq(emailMessages.id, row.id));
      this.logger.error({ ...context, code: error.code }, 'Email refused for good');
      return 'failed';
    }
  }

  /**
   * Takes the email for this run, atomically, so two runs of the same job (BullMQ's stalled-job
   * re-run, or concurrent workers) never both send it. A row is free while `updated_at` still
   * equals `created_at` (never claimed, or released) or once the lease has run out (its run
   * died); claiming moves `updated_at` past `created_at`. Row locking makes the conditional
   * UPDATE a compare-and-set: a second run waits for the first, then finds the row taken.
   */
  private async claim(dedupKey: string): Promise<Claim | 'sent' | 'failed'> {
    const [claimed] = await this.db
      .update(emailMessages)
      .set({
        // Strictly after `created_at`, so a claim never reads as free.
        updatedAt: sql`greatest(clock_timestamp(), ${emailMessages.createdAt} + interval '1 microsecond')`,
      })
      .where(
        and(
          eq(emailMessages.dedupKey, dedupKey),
          eq(emailMessages.status, 'pending'),
          or(
            eq(emailMessages.updatedAt, emailMessages.createdAt),
            sql`${emailMessages.updatedAt} < now() - ${SEND_LEASE_MS} * interval '1 millisecond'`,
          ),
        ),
      )
      // As text: a JS Date would drop the microseconds `release` compares.
      .returning({
        id: emailMessages.id,
        claimedAt: sql<string>`${emailMessages.updatedAt}::text`,
      });
    if (claimed !== undefined) return claimed;

    const [row] = await this.db
      .select({ id: emailMessages.id, status: emailMessages.status })
      .from(emailMessages)
      .where(eq(emailMessages.dedupKey, dedupKey));
    if (row === undefined) throw new Error(`No email row for ${dedupKey}`);
    if (row.status === 'sent' || row.status === 'failed') return row.status;
    throw new EmailInProgressError(row.id);
  }

  /**
   * Frees our claim after a failure worth retrying, so the retry need not wait out the lease.
   * Only while it is still ours; if this fails, the lease runs out on its own.
   */
  private async release(claim: Claim): Promise<void> {
    try {
      await this.db
        .update(emailMessages)
        .set({ updatedAt: sql`${emailMessages.createdAt}` })
        .where(
          and(
            eq(emailMessages.id, claim.id),
            eq(emailMessages.status, 'pending'),
            sql`${emailMessages.updatedAt} = ${claim.claimedAt}::timestamptz`,
          ),
        );
    } catch (error) {
      this.logger.warn({ err: error, emailId: claim.id }, 'Could not release an email claim');
    }
  }
}
