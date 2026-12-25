import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import {
  EmailVerificationService,
  VERIFICATION_LINK_MS,
} from '../users/email-verification.service.js';
import { userVerificationRequested } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { renderEmailVerification } from './templates/email-verification.js';

/**
 * The verification email (#267, ADR 0023). The token is made only as the email is sent, so it
 * is never stored anywhere but as a hash; a repeat of an email already sent leaves it alone.
 */
@Injectable()
export class EmailVerificationJob implements JobHandler<EventEnvelope<{ userId: string }>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.email_verification';
  readonly consumes = userVerificationRequested;
  readonly schema = envelopeSchema(userVerificationRequested);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(EmailVerificationService) private readonly verification: EmailVerificationService,
  ) {}

  async handle(data: EventEnvelope<{ userId: string }>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const { userId } = data.payload;
    // Verified meanwhile (through an earlier link): nothing to send.
    const pending = await this.verification.pendingVerification(userId);
    if (pending === undefined) return;
    await this.emails.sendOnce({
      dedupKey: `${data.eventId}.email_verification`,
      template: 'email_verification',
      locale: pending.locale,
      to: pending.email,
      // Late, the person has asked again or moved on; the link would live no longer either.
      link: { requestedAt: data.occurredAt, usefulForMs: VERIFICATION_LINK_MS },
      render: async () => {
        const issued = await this.verification.issueToken(userId);
        // Verified between the check and now: the retry finds nothing to send.
        if (issued === undefined) throw new Error(`User ${userId} needs no verification email`);
        return renderEmailVerification({
          locale: issued.locale,
          firstName: issued.firstName,
          verifyUrl: storefrontLink(
            storefront,
            issued.locale,
            `/verify-email#token=${encodeURIComponent(issued.token)}`,
          ),
        });
      },
    });
  }
}
