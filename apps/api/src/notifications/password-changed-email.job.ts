import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { AccountContactReader } from '../users/account-contact.reader.js';
import { userPasswordChanged } from '../users/users.events.js';
import type { PasswordChange } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { renderPasswordChanged } from './templates/password-changed.js';

type Payload = Readonly<{ userId: string; change: PasswordChange }>;

/** Tells people that their password was changed (#588), so a change by someone else is seen. */
@Injectable()
export class PasswordChangedEmailJob implements JobHandler<EventEnvelope<Payload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.password_changed';
  readonly consumes = userPasswordChanged;
  readonly schema = envelopeSchema(userPasswordChanged);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(AccountContactReader) private readonly accounts: AccountContactReader,
  ) {}

  async handle({ eventId, occurredAt, payload }: EventEnvelope<Payload>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const contact = await this.accounts.contactOf(payload.userId);
    // The account was deleted meanwhile: nobody to tell.
    if (contact === undefined) return;
    await this.emails.sendOnce({
      dedupKey: `${eventId}.password_changed`,
      template: 'password_changed',
      locale: contact.locale,
      to: contact.email,
      render: (frame) =>
        renderPasswordChanged({
          frame,
          locale: contact.locale,
          firstName: contact.confirmedName,
          change: payload.change,
          at: occurredAt,
          newPasswordUrl: storefrontLink(storefront, contact.locale, '/reset-password'),
        }),
    });
  }
}
