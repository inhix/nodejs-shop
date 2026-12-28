import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { SupportMessagesService } from '../support/support-messages.service.js';
import { supportMessageReceived } from '../support/support.events.js';
import type { SupportMessageReceived } from '../support/support.events.js';
import { EmailService } from './email.service.js';
import { renderSupportMessage } from './templates/support-message.js';

/** Sends a customer's message to the support address; an answer goes to the customer (#695). */
@Injectable()
export class SupportMessageEmailJob implements JobHandler<EventEnvelope<SupportMessageReceived>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.email_support_message';
  readonly consumes = supportMessageReceived;
  readonly schema = envelopeSchema(supportMessageReceived);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(SupportMessagesService) private readonly messages: SupportMessagesService,
  ) {}

  async handle({ eventId, payload }: EventEnvelope<SupportMessageReceived>): Promise<void> {
    const { supportEmail: to, shopName } = this.emails;
    if (to === undefined || shopName === undefined) return;
    const message = await this.messages.find(payload.messageId);
    // Deleted meanwhile: there is nothing to send any more.
    if (message === undefined) return;
    await this.emails.sendOnce({
      dedupKey: `${eventId}.support_message`,
      template: 'support_message',
      locale: 'uk',
      to,
      replyTo: message.email,
      render: () =>
        renderSupportMessage({ ...message, sentAt: message.createdAt.toISOString() }, shopName),
    });
  }
}
