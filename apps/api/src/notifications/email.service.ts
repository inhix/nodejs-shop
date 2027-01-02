import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { and, asc, eq, gt, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { EMAIL_SENDER, EmailSendError } from './email-sender.js';
import type { EmailSender } from './email-sender.js';
import { emailMessages } from './notifications.schema.js';
import { EmailFrames } from './email-frames.service.js';
import type { EmailFrameSource } from './email-frames.service.js';
import type { RenderedEmail } from './templates/format.js';
import type { EmailFrame } from './templates/layout.js';

/** Who the shop's emails come from (ADR 0023). */
export interface EmailSettings {
  readonly from: { readonly address: string; readonly name: string | null };
  /** The shop's name, for alerts to its staff (#666). */
  readonly shopName: string;
  /** The shop's support address: customers are told to answer the email (#476 U3). */
  readonly replyTo: string;
  /** The storefront's public address, for links. */
  readonly storefrontUrl: string;
  /** Where staff alerts go; null sends none (#265). */
  readonly staffAlertEmail: string | null;
}

export const EMAIL_SETTINGS = Symbol('EMAIL_SETTINGS');

export type SendOutcome = 'sent' | 'already_sent' | 'failed' | 'not_configured' | 'outdated';

export interface EmailToSend {
  /** `{eventId}.{template}`: the same email is sent once, however often the job runs. */
  readonly dedupKey: string;
  readonly template: string;
  readonly locale: Locale;
  /** Never stored or logged; only its hash is. */
  readonly to: string;
  /** Where an answer goes, when not to the shop: a customer's own address (#695). */
  readonly replyTo?: string;
  /**
   * Called only when the email is really sent (never for one already sent), so a template can
   * create what it carries, e.g. a verification token, at that moment (#267). `frame`: what
   * surrounds an email to a customer (ADR 0062); one to staff stays plain.
   */
  readonly render: (frame: EmailFrame) => RenderedEmail | Promise<RenderedEmail>;
  /**
   * For an email with a one-time link somebody is waiting for: it is not sent once the request
   * is older than this, nor when a newer email of its kind exists, whose link it would replace.
   */
  readonly link?: { readonly requestedAt: string; readonly usefulForMs: number };
}

/** An email the hourly job tries again. */
export interface WaitingEmail {
  readonly id: string;
  readonly dedupKey: string;
}

/**
 * How long a run that claimed an email keeps it (ADR 0023): longer than rendering and one send
 * (each sender gives up within seconds), so a live run is never overtaken, and short enough
 * that a run which died mid-send leaves the email to a retry a few minutes later.
 */
export const SEND_LEASE_MS = 2 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** An email's own job retries for about 21 minutes (ADR 0018); the hourly job waits it out. */
export const LATE_AFTER_MS = 30 * MINUTE_MS;

/** How long an email SES does not take is tried (#476 Q2). */
export const GIVE_UP_AFTER_MS = 3 * DAY_MS;

/**
 * How long the record of an email is kept (#476 U10); the privacy policy says it too. Nothing needs
 * an older one: the hourly job looks back 7 days, as long as the outbox keeps the event, and a job
 * that failed can be run again by hand for 30 days (`removeOnFail`).
 */
export const EMAIL_RETENTION_MS = 90 * DAY_MS;

/** Emails one hourly run takes at most, oldest first. */
const LATE_BATCH = 1_000;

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
 * Sends an email at most once per dedup key (ADR 0023). A refusal of the message itself is final
 * (`failed`, logged); any other error throws, so the job retries, and after it the hourly
 * `LateEmailsJob`. A run claims the row before
 * sending, so two runs of one job never both send. The duplicates left are SES taking an email
 * whose answer is then lost, and a worker that stops before it could save `sent` (accepted in
 * ADR 0023).
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  /**
   * Emails that are out but whose row is not saved yet: dedup key to message ID. In memory, since
   * the database is what failed (#476 U7).
   */
  private readonly unsaved = new Map<string, string>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender | undefined,
    @Inject(EMAIL_SETTINGS) private readonly settings: EmailSettings | undefined,
    @Inject(EmailFrames) private readonly frames: EmailFrameSource,
  ) {}

  /** The storefront's address, for building links; undefined when email is off. */
  get storefrontUrl(): string | undefined {
    return this.settings?.storefrontUrl;
  }

  /** Where staff alerts go; undefined when email or alerts are off. */
  get staffAlertEmail(): string | undefined {
    return this.settings?.staffAlertEmail ?? undefined;
  }

  /** The shop's support address; undefined when email is off. */
  get supportEmail(): string | undefined {
    return this.settings?.replyTo;
  }

  /** The shop's name; undefined when email is off. */
  get shopName(): string | undefined {
    return this.settings?.shopName;
  }

  /** Whether this email is out, or refused for good: `sendOnce` would not send it again. */
  async isSettled(dedupKey: string): Promise<boolean> {
    const alreadyOut = this.unsaved.get(dedupKey);
    if (alreadyOut !== undefined) {
      await this.saveSent(dedupKey, alreadyOut);
      return true;
    }
    const [row] = await this.db
      .select({ status: emailMessages.status })
      .from(emailMessages)
      .where(eq(emailMessages.dedupKey, dedupKey));
    return row !== undefined && row.status !== 'pending';
  }

  async sendOnce(email: EmailToSend): Promise<SendOutcome> {
    if (this.sender === undefined || this.settings === undefined) return 'not_configured';
    const alreadyOut = this.unsaved.get(email.dedupKey);
    if (alreadyOut !== undefined) {
      await this.saveSent(email.dedupKey, alreadyOut);
      return 'already_sent';
    }
    const { link } = email;
    if (link !== undefined && Date.now() - Date.parse(link.requestedAt) > link.usefulForMs) {
      return 'outdated';
    }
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
    if (link !== undefined && (await this.hasNewer(email.dedupKey))) return 'outdated';
    const row = await this.claim(email.dedupKey);
    if (row === 'sent') return 'already_sent';
    if (row === 'failed') return 'failed';

    const context = { emailId: row.id, template: email.template, recipientHash: hash };
    let messageId: string;
    try {
      const frame = await this.frames.frameFor(email.locale, this.settings);
      const rendered = await email.render(frame);
      ({ messageId } = await this.sender.send({
        from: this.settings.from,
        replyTo: email.replyTo ?? this.settings.replyTo,
        to: email.to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        tags: { template: email.template },
      }));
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
    // Outside the `try`: the claim is not released, so no other worker sends it meanwhile.
    this.unsaved.set(email.dedupKey, messageId);
    await this.saveSent(email.dedupKey, messageId);
    this.logger.log(context, 'Email sent');
    return 'sent';
  }

  private async saveSent(dedupKey: string, messageId: string): Promise<void> {
    await this.db
      .update(emailMessages)
      .set({ status: 'sent', providerMessageId: messageId, sentAt: sql`now()` })
      .where(eq(emailMessages.dedupKey, dedupKey));
    this.unsaved.delete(dedupKey);
  }

  /** Emails their own jobs could not send, oldest first (`LateEmailsJob`). */
  async waiting(): Promise<WaitingEmail[]> {
    return this.db
      .select({ id: emailMessages.id, dedupKey: emailMessages.dedupKey })
      .from(emailMessages)
      .where(and(recentlyPending(), olderThan(LATE_AFTER_MS)))
      .orderBy(asc(emailMessages.id))
      .limit(LATE_BATCH);
  }

  /** Closes an email there is no longer a reason to send; one being sent now is left alone. */
  async closeOutdated(id: string): Promise<void> {
    await this.db
      .update(emailMessages)
      .set({ status: 'failed', failureReason: 'outdated' })
      .where(and(eq(emailMessages.id, id), eq(emailMessages.status, 'pending'), unclaimed()));
  }

  /** Closes the emails that waited `GIVE_UP_AFTER_MS`, so none goes out later; how many. */
  async giveUp(): Promise<number> {
    const closed = await this.db
      .update(emailMessages)
      .set({ status: 'failed', failureReason: 'gave_up' })
      .where(and(recentlyPending(), olderThan(GIVE_UP_AFTER_MS), unclaimed()))
      .returning({ id: emailMessages.id });
    return closed.length;
  }

  /**
   * Deletes up to `limit` records older than `EMAIL_RETENTION_MS`; returns how many. Never one a run
   * is sending from right now: without it, the next run would send the email again. By ID, as in
   * `recentlyPending`, so this needs no index.
   */
  async deleteOld(limit: number): Promise<number> {
    const batch = this.db
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(
        and(
          lt(emailMessages.id, sql`uuidv7(${-EMAIL_RETENTION_MS} * interval '1 millisecond')`),
          or(ne(emailMessages.status, 'pending'), unclaimed()),
        ),
      )
      .limit(limit)
      .for('update', { skipLocked: true });
    const deleted = await this.db
      .delete(emailMessages)
      .where(inArray(emailMessages.id, batch))
      .returning({ id: emailMessages.id });
    return deleted.length;
  }

  /**
   * Whether an email of the same kind to the same address was started for a newer request. The
   * dedup key starts with the event's UUIDv7, so its order is the order of the requests: the row's
   * own time is that of the first run, and an older request may run for the first time after a
   * newer one (#427 O3).
   */
  private async hasNewer(dedupKey: string): Promise<boolean> {
    const own = alias(emailMessages, 'own');
    const newer = await this.db
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .innerJoin(
        own,
        and(
          eq(emailMessages.recipientHash, own.recipientHash),
          eq(emailMessages.template, own.template),
          gt(emailMessages.dedupKey, own.dedupKey),
        ),
      )
      .where(eq(own.dedupKey, dedupKey))
      .limit(1);
    return newer.length > 0;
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
        and(eq(emailMessages.dedupKey, dedupKey), eq(emailMessages.status, 'pending'), unclaimed()),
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

/** No live run holds the row (see `claim`). */
function unclaimed() {
  return or(
    eq(emailMessages.updatedAt, emailMessages.createdAt),
    sql`${emailMessages.updatedAt} < now() - ${SEND_LEASE_MS} * interval '1 millisecond'`,
  );
}

/**
 * Pending rows of the last 7 days, as long as the outbox keeps their events. By ID: a UUIDv7
 * starts with its time, so the primary key serves this and `status` needs no index.
 */
function recentlyPending() {
  return and(
    eq(emailMessages.status, 'pending'),
    sql`${emailMessages.id} > uuidv7(interval '-7 days')`,
  );
}

function olderThan(ms: number) {
  return sql`${emailMessages.createdAt} < now() - ${ms} * interval '1 millisecond'`;
}
