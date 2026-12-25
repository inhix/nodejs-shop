import { Inject, Injectable } from '@nestjs/common';

import { payoutMismatch } from '../payments/payments.events.js';
import type { PayoutMismatchPayload } from '../payments/payments.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { StaffAlerts } from './staff-alerts.service.js';
import { formatMoney } from './templates/format.js';

const KINDS: Readonly<Record<string, string>> = {
  missing_here: 'оплачено у провайдера, у магазині не зараховано',
  missing_there: 'у магазині оплачено, у провайдера немає',
  amount: 'різні суми',
};

const uah = (amount: number | null) => (amount === null ? '—' : formatMoney(amount, 'UAH', 'uk'));

/** Staff alert for the daily payout check's differences (#297). */
@Injectable()
export class PayoutMismatchAlertJob implements JobHandler<EventEnvelope<PayoutMismatchPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_payout_mismatch';
  readonly consumes = payoutMismatch;
  readonly schema = envelopeSchema(payoutMismatch);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<PayoutMismatchPayload>): Promise<void> {
    const { provider, day, total, mismatches } = data.payload;
    await this.alerts.send(data.eventId, null, {
      title: `Розбіжність виплат ${provider} за ${day}`,
      facts: [
        ['Розбіжностей', String(total)],
        ...mismatches.map(
          (mismatch) =>
            [
              mismatch.orderNumber === null
                ? `Платіж ${mismatch.paymentId}`
                : `Замовлення №${String(mismatch.orderNumber)}`,
              `${KINDS[mismatch.kind] ?? mismatch.kind}: провайдер ${uah(mismatch.providerAmount)}, магазин ${uah(mismatch.ourAmount)}`,
            ] as const,
        ),
        ...(total > mismatches.length
          ? ([
              ['…', `ще ${String(total - mismatches.length)}: повний список є у розробника`],
            ] as const)
          : []),
      ],
      action:
        'Звірте платежі в кабінеті провайдера. Інструкція: docs/runbooks/money-problems.md, розділ «Розбіжність виплат».',
    });
  }
}
