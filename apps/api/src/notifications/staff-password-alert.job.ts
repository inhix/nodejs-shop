import { Inject, Injectable } from '@nestjs/common';

import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { AccountContactReader } from '../users/account-contact.reader.js';
import { userStaffPasswordGuessed } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { StaffAlerts } from './staff-alerts.service.js';
import { formatKyivTime } from './templates/format.js';

/** Tells staff that somebody keeps trying passwords on a colleague's account (#678). */
@Injectable()
export class StaffPasswordAlertJob implements JobHandler<
  EventEnvelope<Readonly<{ userId: string }>>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_staff_password_guessing';
  readonly consumes = userStaffPasswordGuessed;
  readonly schema = envelopeSchema(userStaffPasswordGuessed);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(AccountContactReader) private readonly accounts: AccountContactReader,
  ) {}

  async handle({
    eventId,
    occurredAt,
    payload,
  }: EventEnvelope<Readonly<{ userId: string }>>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const contact = await this.accounts.contactOf(payload.userId);
    // The account was deleted meanwhile: nothing left to protect.
    if (contact === undefined) return;
    await this.alerts.send(eventId, null, {
      title: 'Хтось підбирає пароль працівника',
      facts: [
        ['Працівник', contact.email],
        [
          'Неправильних паролів за годину',
          `${String(RATE_LIMITS.staffLoginFailuresPerAccount.limit)} або більше`,
        ],
        ['Час', `${formatKyivTime(occurredAt, 'uk')} (Київ)`],
      ],
      action: `Працівник може входити, як завжди. Самого пароля для входу в адмінку мало: потрібен ще код із застосунку на телефоні. Перевірте, чи працівник уже налаштував двоетапний вхід. Якщо пароль простий або використовується ще десь, нехай задасть новий: ${storefrontLink(storefront, 'uk', '/reset-password')}.`,
    });
  }
}
