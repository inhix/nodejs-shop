import { Inject, Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LOCALE, EMAIL_FRAME_PATH, emailFrameSchema } from '@shop/contracts';
import type { ContactDetails, EmailFrameParts, Locale } from '@shop/contracts';

import { storefrontLink } from '../platform/storefront-link.js';
import { ContactDetailsService } from '../settings/contact-details.service.js';
import type { EmailFrame } from './templates/layout.js';

/** What an email's frame falls back to, from the worker's own settings. */
export interface FrameSettings {
  readonly shopName: string;
  readonly replyTo: string;
  readonly storefrontUrl: string;
}

/** Where `EmailService` gets the frame of an email. It never throws: no email waits for a logo. */
export interface EmailFrameSource {
  frameFor(locale: Locale, settings: FrameSettings): Promise<EmailFrame>;
}

/** A new logo shows in emails this long after the storefront has it. */
const KEEP_MS = 5 * 60 * 1000;
/** While the storefront does not answer, emails do not each wait for it. */
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 3_000;

/**
 * The logo, the shop's name in each language and its contacts, around every email to a customer
 * (ADR 0062). The storefront has the logo and the names (ADR 0045); the contacts are the admin's
 * settings, until their first save the storefront's. For whatever cannot be read, the last answer
 * counts, else what the worker knows itself.
 */
@Injectable()
export class EmailFrames implements EmailFrameSource {
  private readonly logger = new Logger(EmailFrames.name);
  private parts: EmailFrameParts | undefined;
  private askAgainAt = 0;
  /** As last read; `null`: staff have saved none yet, `undefined`: not read yet. */
  private saved: ContactDetails | null | undefined;

  constructor(@Inject(ContactDetailsService) private readonly contacts: ContactDetailsService) {}

  async frameFor(locale: Locale, settings: FrameSettings): Promise<EmailFrame> {
    const { shopName, replyTo, storefrontUrl } = settings;
    const [parts, saved] = await Promise.all([this.partsOf(storefrontUrl), this.savedContacts()]);
    // Unknown is not the same as none: the storefront's may be a phone number of long ago.
    const details = saved === null ? parts?.contactDetails : saved;
    const logo = parts?.logo ?? null;
    return {
      shopName: parts?.names[locale] ?? shopName,
      shopUrl: storefrontLink(storefrontUrl, locale, '/').replace(/\/$/, ''),
      logo:
        logo === null
          ? null
          : { url: `${storefrontUrl}${logo.path}`, width: logo.width, height: logo.height },
      contacts: {
        phone: filled(details?.phone),
        email: filled(details?.email) ?? replyTo,
        hours: filled(details?.hours[locale]) ?? filled(details?.hours[DEFAULT_LOCALE]),
      },
    };
  }

  /** From the storefront, kept a few minutes; the last answer while it does not give another. */
  private async partsOf(storefrontUrl: string): Promise<EmailFrameParts | undefined> {
    if (Date.now() < this.askAgainAt) return this.parts;
    try {
      const response = await fetch(`${storefrontUrl}${EMAIL_FRAME_PATH}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`The storefront answered HTTP ${String(response.status)}`);
      this.parts = emailFrameSchema.parse(await response.json());
      this.askAgainAt = Date.now() + KEEP_MS;
    } catch (error) {
      this.askAgainAt = Date.now() + RETRY_MS;
      this.logger.warn({ err: error }, 'The logo and contacts for emails could not be read');
    }
    return this.parts;
  }

  private async savedContacts(): Promise<ContactDetails | null | undefined> {
    try {
      this.saved = (await this.contacts.forCustomers()).details;
    } catch (error) {
      this.logger.warn({ err: error }, 'The saved contacts for emails could not be read');
    }
    return this.saved;
  }
}

function filled(text: string | undefined): string | null {
  return text === undefined || text.trim() === '' ? null : text;
}
