import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { AccountContactReader } from '../users/account-contact.reader.js';
import { userSecondFactorChanged } from '../users/users.events.js';
import type { SecondFactorChange } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { renderSecondFactorChanged } from './templates/second-factor-changed.js';

type Payload = Readonly<{ userId: string; change: SecondFactorChange }>;

/** Tells staff that their second factor changed (#473), so a change by someone else is seen. */
@Injectable()
export class SecondFactorEmailJob implements JobHandler<EventEnvelope<Payload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.second_factor_changed';
  readonly consumes = userSecondFactorChanged;
  readonly schema = envelopeSchema(userSecondFactorChanged);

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
      dedupKey: `${eventId}.second_factor_changed`,
      template: 'second_factor_changed',
      locale: contact.locale,
      to: contact.email,
      render: (frame) =>
        renderSecondFactorChanged({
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
