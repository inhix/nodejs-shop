import { Inject, Injectable } from '@nestjs/common';

import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { AccountContactReader } from '../users/account-contact.reader.js';
import { userSecondFactorLimitReached } from '../users/users.events.js';
import { EmailService } from './email.service.js';
import { StaffAlerts } from './staff-alerts.service.js';
import { formatKyivTime } from './templates/format.js';

/**
 * Tells staff that somebody who knows a colleague's password keeps entering wrong codes (#477 V5).
 * The alert names the account by its email address (the owner's decision, 2026-12-25), never a code.
 */
@Injectable()
export class SecondFactorLimitAlertJob implements JobHandler<
  EventEnvelope<Readonly<{ userId: string }>>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_second_factor_limit';
  readonly consumes = userSecondFactorLimitReached;
  readonly schema = envelopeSchema(userSecondFactorLimitReached);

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
      title: 'Хтось не може пройти двоетапний вхід',
      facts: [
        ['Працівник', contact.email],
        ['Неправильних кодів за 15 хвилин', String(RATE_LIMITS.secondFactorFailuresPerUser.limit)],
        ['Час', `${formatKyivTime(occurredAt, 'uk')} (Київ)`],
      ],
      action: `Коди вводить той, хто вже знає пароль цього працівника. Запитайте колегу особисто або зателефонуйте на відомий вам номер. Якщо це були не вони, нехай одразу задасть новий пароль: ${storefrontLink(storefront, 'uk', '/reset-password')}. Якщо це були вони, спробувати знову можна буде щонайпізніше за 15 хвилин.`,
    });
  }
}
