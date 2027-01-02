import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { PasswordResetService, RESET_LINK_MS } from '../users/password-reset.service.js';
import { userPasswordResetRequested } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { renderPasswordReset } from './templates/password-reset.js';

type Payload = Readonly<z.infer<typeof userPasswordResetRequested.schema>>;

/**
 * The password reset email. As with verification (#267), the token is made only as the email
 * is sent, so it is stored nowhere but as a hash, and a repeat of an email already sent leaves
 * the link in it working.
 */
@Injectable()
export class PasswordResetEmailJob implements JobHandler<EventEnvelope<Payload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.password_reset';
  readonly consumes = userPasswordResetRequested;
  readonly schema = envelopeSchema(userPasswordResetRequested);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(PasswordResetService) private readonly passwordReset: PasswordResetService,
  ) {}

  async handle(data: EventEnvelope<Payload>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const { userId, reason } = data.payload;
    const recipient = await this.passwordReset.recipient(userId);
    // The account was deleted meanwhile: nothing to send.
    if (recipient === undefined) return;
    await this.emails.sendOnce({
      dedupKey: `${data.eventId}.password_reset`,
      template: 'password_reset',
      locale: recipient.locale,
      to: recipient.email,
      // Late, the person has asked again or moved on; the link would live no longer either.
      link: { requestedAt: data.occurredAt, usefulForMs: RESET_LINK_MS },
      render: async (frame) => {
        const issued = await this.passwordReset.issueToken(userId);
        if (issued === undefined) throw new Error(`User ${userId} no longer exists`);
        return renderPasswordReset({
          frame,
          locale: issued.locale,
          firstName: issued.confirmedName,
          reason,
          resetUrl: storefrontLink(
            storefront,
            issued.locale,
            `/reset-password#token=${encodeURIComponent(issued.token)}`,
          ),
        });
      },
    });
  }
}
