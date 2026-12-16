import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';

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

/** SHA-256 of the lowercased address: lets us find someone's emails without keeping the address. */
export function recipientHash(address: string): string {
  return createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
}

/**
 * Sends an email at most once per dedup key (ADR 0023). Throttling, 5xx and no answer throw, so
 * the job retries; any other refusal is final (`failed`, logged). The only duplicate left is SES
 * taking an email whose answer is then lost (accepted in ADR 0023).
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
    const [row] = await this.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.dedupKey, email.dedupKey));
    if (row === undefined) throw new Error(`No email row for ${email.dedupKey}`);
    if (row.status === 'sent') return 'already_sent';
    if (row.status === 'failed') return 'failed';

    const rendered = await email.render();
    const context = { emailId: row.id, template: email.template, recipientHash: hash };
    try {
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
      if (!(error instanceof EmailSendError) || error.retryable) throw error;
      await this.db
        .update(emailMessages)
        .set({ status: 'failed', failureReason: error.code.slice(0, 200) })
        .where(eq(emailMessages.id, row.id));
      this.logger.error({ ...context, code: error.code }, 'Email refused for good');
      return 'failed';
    }
  }
}
