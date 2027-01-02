import { Inject, Injectable, Logger } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { SupportAlertsService } from '../support/support-alerts.service.js';
import type { WaitingRequest } from '../support/support-alerts.service.js';
import { supportRequestReceived, supportRequestsWaiting } from '../support/support.events.js';
import type { SupportRequestReceived, SupportRequestsWaiting } from '../support/support.events.js';
import { EmailService } from './email.service.js';
import { STAFF_MESSENGER, StaffMessageError } from './staff-messenger.js';
import type { StaffMessenger } from './staff-messenger.js';
import { newRequestText, reminderText, requestsUrl } from './support-alert-texts.js';
import { renderStaffAlert } from './templates/staff-alert.js';

/** The admin's public address, for links in alerts; undefined when it is not set. */
export const ADMIN_URL = Symbol('ADMIN_URL');

/**
 * Sends to the staff's group what is still waiting. Does nothing without a messenger: the email
 * goes out either way. A send whose answer is lost is repeated, so an alert may come twice.
 */
@Injectable()
export class StaffGroup {
  private readonly logger = new Logger(StaffGroup.name);

  constructor(
    @Inject(STAFF_MESSENGER) private readonly messenger: StaffMessenger | undefined,
    @Inject(ADMIN_URL) private readonly adminUrl: string | undefined,
    @Inject(SupportAlertsService) private readonly alerts: SupportAlertsService,
  ) {}

  async tell(
    ids: readonly string[],
    textOf: (requests: readonly WaitingRequest[]) => string,
  ): Promise<void> {
    if (this.messenger === undefined) return;
    const requests = await this.alerts.stillWaiting(ids);
    if (requests.length === 0) return;
    try {
      await this.messenger.send({
        text: textOf(requests),
        link:
          this.adminUrl === undefined
            ? null
            : { label: 'Відкрити в адмін-панелі', url: requestsUrl(this.adminUrl, requests) },
        silent: !(await this.alerts.isOpen(new Date())),
      });
    } catch (error) {
      if (!(error instanceof StaffMessageError) || error.retryable) throw error;
      // Trying again would not help: the token, the group or its ID is wrong.
      this.logger.error(
        { reason: error.message, requests: requests.length },
        'Alert to the staff group refused',
      );
    }
  }
}

/** "A new message" in the staff's group, at once (#820). */
@Injectable()
export class SupportRequestAlertJob implements JobHandler<EventEnvelope<SupportRequestReceived>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_support_request';
  readonly consumes = supportRequestReceived;
  readonly schema = envelopeSchema(supportRequestReceived);

  constructor(@Inject(StaffGroup) private readonly group: StaffGroup) {}

  async handle({ payload }: EventEnvelope<SupportRequestReceived>): Promise<void> {
    await this.group.tell([payload.requestId], ([request]) =>
      request === undefined ? '' : newRequestText(request),
    );
  }
}

/** "Nobody has taken it yet" in the staff's group. */
@Injectable()
export class SupportReminderAlertJob implements JobHandler<EventEnvelope<SupportRequestsWaiting>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_support_waiting';
  readonly consumes = supportRequestsWaiting;
  readonly schema = envelopeSchema(supportRequestsWaiting);

  constructor(@Inject(StaffGroup) private readonly group: StaffGroup) {}

  async handle({ payload }: EventEnvelope<SupportRequestsWaiting>): Promise<void> {
    await this.group.tell(payload.requestIds, reminderText);
  }
}

/** The same by email, so that it arrives when the messenger is off, down or not read. */
@Injectable()
export class SupportReminderEmailJob implements JobHandler<EventEnvelope<SupportRequestsWaiting>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.email_support_waiting';
  readonly consumes = supportRequestsWaiting;
  readonly schema = envelopeSchema(supportRequestsWaiting);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(SupportAlertsService) private readonly alerts: SupportAlertsService,
    @Inject(ADMIN_URL) private readonly adminUrl: string | undefined,
  ) {}

  async handle({ eventId, payload }: EventEnvelope<SupportRequestsWaiting>): Promise<void> {
    const { supportEmail: to, shopName } = this.emails;
    if (to === undefined || shopName === undefined) return;
    const requests = await this.alerts.stillWaiting(payload.requestIds);
    const [first] = requests;
    // Taken meanwhile: nothing to remind of any more.
    if (first === undefined) return;
    const page =
      this.adminUrl === undefined
        ? 'Відкрийте «Звернення» в адмін-панелі.'
        : `Відкрийте в адмін-панелі: ${requestsUrl(this.adminUrl, requests)}`;
    await this.emails.sendOnce({
      dedupKey: `${eventId}.support_reminder`,
      template: 'support_reminder',
      locale: 'uk',
      to,
      render: () =>
        renderStaffAlert(
          {
            title: 'Покупці чекають на відповідь',
            orderNumber: null,
            facts: [
              ['Ніхто ще не взяв звернень', String(requests.length)],
              ...(requests.length === 1 && first.orderNumber !== null
                ? ([
                    ['Замовлення', `№${String(first.orderNumber)} (номер вписав покупець)`],
                  ] as const)
                : []),
            ],
            action: `${page} Натисніть «Взяти», щоб колеги знали, що ви відповідаєте.`,
          },
          shopName,
        ),
    });
  }
}
