import { Inject, Injectable } from '@nestjs/common';

import {
  fiscalReceiptFailed,
  fiscalReceiptsOverdue,
} from '../fiscalization/fiscalization.events.js';
import type {
  FiscalReceiptEventPayload,
  FiscalReceiptsOverduePayload,
} from '../fiscalization/fiscalization.events.js';
import {
  paymentExcess,
  paymentPartlyRefunded,
  refundFailed,
  refundReturnedToCard,
  refundWaitingForIncome,
  refundSucceeded,
} from '../payments/payments.events.js';
import type {
  PaymentEventPayload,
  PaymentPartlyRefundedPayload,
  RefundEventPayload,
  RefundReturnedToCardPayload,
  RefundWaitingForIncomePayload,
} from '../payments/payments.events.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { shipmentFailed, shipmentNeedsCheck } from '../shipping/shipping.events.js';
import type {
  ShipmentCheckEventPayload,
  ShipmentFailedEventPayload,
} from '../shipping/shipping.events.js';
import { StaffAlerts } from './staff-alerts.service.js';
import { formatMoney } from './templates/format.js';

const uah = (amount: number) => formatMoney(amount, 'UAH', 'uk');

const EXCESS_REASONS: Readonly<Record<string, string>> = {
  duplicate: 'замовлення оплачено двічі',
  order_not_payable: 'оплата надійшла, коли замовлення вже не можна було оплатити',
};

/** What staff do about a failed receipt: the same advice as on the order's page. */
const RECEIPT_ADVICE = {
  byHand:
    'Відкрийте замовлення. Якщо чек там уже «видано вручну», робити нічого не треба. Якщо ні, видайте його в кабінеті Checkbox і запишіть номер у замовленні кнопкою «Чек видано вручну».',
  // A new waybill gets a new draft: a receipt made by hand as well would be the customer's second.
  notDue:
    'Поки що не видавайте чек вручну: покупець ще не забрав посилку. Якщо вона ще у вас, з’ясуйте причину, видаліть накладну й створіть нову: магазин спробує видати чек ще раз. Якщо посилка вже в дорозі, дочекайтеся, поки покупець її забере. Тоді видайте чек у кабінеті Checkbox і запишіть номер у замовленні кнопкою «Чек видано вручну».',
};

/** Money the order could not use (`payment.excess`): it is refunded automatically (#257). */
@Injectable()
export class ExcessPaymentAlertJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_excess_payment';
  readonly consumes = paymentExcess;
  readonly schema = envelopeSchema(paymentExcess);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(OrdersService) private readonly orders: OrdersService,
  ) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    const payment = await this.payments.paymentForReceipt(data.payload.paymentId);
    const reason = data.payload.excessReason;
    const order = await this.orders.orderForEmail(data.payload.orderId);
    // The receipts are for the order's lines, so they never add up to another sum (ADR 0021).
    const otherSum =
      payment !== undefined && order !== undefined && payment.amount !== order.order.total.amount;
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Зайва оплата',
      facts: [
        ['Сума', payment === undefined ? '?' : uah(payment.amount)],
        [
          'Причина',
          otherSum
            ? `сума не така, як у замовленні (${uah(order.order.total.amount)})`
            : reason === null
              ? '?'
              : (EXCESS_REASONS[reason] ?? reason),
        ],
        ['Провайдер', data.payload.provider],
        ['Платіж', data.payload.paymentId],
      ],
      action: otherSum
        ? 'Магазин сам поверне гроші покупцеві: перевірте в замовленні, що повернення завершилося. Чеки на таку суму магазин не видасть. Видайте в кабінеті Checkbox чек продажу, а після повернення грошей — чек повернення, і запишіть обидва номери в замовленні.'
        : 'Магазин сам поверне гроші покупцеві й видасть обидва чеки: продажу та повернення. Перевірте в замовленні, що повернення завершилося. Якщо чек видати не вдасться, ви отримаєте окремий лист.',
    });
  }
}

/** A refund made in the provider's cabinet (`refund.succeeded`, reason `manual`, ADR 0022). */
@Injectable()
export class ManualRefundAlertJob implements JobHandler<EventEnvelope<RefundEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_manual_refund';
  readonly consumes = refundSucceeded;
  readonly schema = envelopeSchema(refundSucceeded);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(data: EventEnvelope<RefundEventPayload>): Promise<void> {
    // Refunds the shop made itself need no alert.
    if (data.payload.reason !== 'manual') return;
    const refund = await this.refunds.refundForReceipt(data.payload.refundId);
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Кошти повернено поза магазином',
      facts: [
        ['Сума', refund === undefined ? '?' : uah(refund.amount)],
        ['Платіж', data.payload.paymentId],
        ['Повернення', data.payload.refundId],
      ],
      action:
        'Хтось повернув оплату в кабінеті провайдера. Статус замовлення не змінено: вирішіть, чи скасувати його.',
    });
  }
}

/** A part of a payment went back in the cabinet, which the shop cannot record (#472 T13). */
@Injectable()
export class PartlyRefundedAlertJob implements JobHandler<
  EventEnvelope<PaymentPartlyRefundedPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_partly_refunded';
  readonly consumes = paymentPartlyRefunded;
  readonly schema = envelopeSchema(paymentPartlyRefunded);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async handle(data: EventEnvelope<PaymentPartlyRefundedPayload>): Promise<void> {
    const { orderId, paymentId, provider } = data.payload;
    const payment = await this.payments.paymentForReceipt(paymentId);
    await this.alerts.send(data.eventId, orderId, {
      title: 'Повернено лише частину оплати',
      facts: [
        ['Сума оплати', payment === undefined ? '?' : uah(payment.amount)],
        ['Провайдер', provider],
        ['Платіж', paymentId],
      ],
      action:
        'Хтось повернув частину оплати в кабінеті провайдера. Магазин працює лише з повним поверненням: він нічого не записав і не видасть чек повернення. Перевірте суму в кабінеті. Інструкція: docs/runbooks/money-problems.md, розділ «Повернено лише частину оплати».',
    });
  }
}

/** The provider refused a refund for good (`refund.failed`): the money is still with the shop. */
@Injectable()
export class RefundFailedAlertJob implements JobHandler<EventEnvelope<RefundEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_refund_failed';
  readonly consumes = refundFailed;
  readonly schema = envelopeSchema(refundFailed);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(data: EventEnvelope<RefundEventPayload>): Promise<void> {
    const refund = (await this.refunds.refundsForOrder(data.payload.orderId)).find(
      (row) => row.id === data.payload.refundId,
    );
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Повернення коштів не вдалося',
      facts: [
        ['Сума', refund === undefined ? '?' : uah(refund.amount.amount)],
        ['Відповідь провайдера', refund?.failureReason ?? '?'],
        ['Повернення', data.payload.refundId],
      ],
      action:
        'Кошти ще в магазині. Перевірте платіж у кабінеті провайдера; система спробує ще раз через добу. Не переказуйте гроші самостійно, доки не натиснете «Повернути переказом» на сторінці замовлення: інакше покупець може отримати їх двічі.',
    });
  }
}

/** The card refund went through while staff were to send, or had sent, a transfer (#484 X3). */
@Injectable()
export class ReturnedToCardAlertJob implements JobHandler<
  EventEnvelope<RefundReturnedToCardPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_returned_to_card';
  readonly consumes = refundReturnedToCard;
  readonly schema = envelopeSchema(refundReturnedToCard);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(data: EventEnvelope<RefundReturnedToCardPayload>): Promise<void> {
    const { orderId, paymentId, refundId, transfer } = data.payload;
    const refund = (await this.refunds.refundsForOrder(orderId)).find((row) => row.id === refundId);
    const recorded = transfer === 'recorded';
    await this.alerts.send(data.eventId, orderId, {
      title: recorded
        ? 'Кошти повернено двічі: переказом і на картку'
        : 'Не надсилайте переказ: кошти вже повернулися на картку',
      facts: [
        ['Сума', refund === undefined ? '?' : uah(refund.amount.amount)],
        ...(recorded ? [['Номер переказу', refund?.reference ?? '?'] as const] : []),
        ['Платіж', paymentId],
        ['Повернення', refundId],
      ],
      action: recorded
        ? 'Перевірте платіж у кабінеті провайдера. Якщо покупець справді отримав гроші двічі, зв’яжіться з ним і домовтеся про повернення зайвої суми.'
        : 'Переказ скасовано в системі, більше нічого робити не потрібно. Якщо ви вже надіслали його з банку, покупець отримав гроші двічі: зв’яжіться з ним і домовтеся про повернення зайвої суми.',
    });
  }
}

/** LiqPay pays a refund from the shop's next payments, or never confirmed it (#472 T6). */
@Injectable()
export class RefundWaitingAlertJob implements JobHandler<
  EventEnvelope<RefundWaitingForIncomePayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_refund_waiting';
  readonly consumes = refundWaitingForIncome;
  readonly schema = envelopeSchema(refundWaitingForIncome);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(data: EventEnvelope<RefundWaitingForIncomePayload>): Promise<void> {
    const { orderId, paymentId, refundId, overdue } = data.payload;
    const refund = (await this.refunds.refundsForOrder(orderId)).find((row) => row.id === refundId);
    await this.alerts.send(data.eventId, orderId, {
      title: overdue
        ? 'LiqPay понад 14 днів не підтверджує повернення'
        : 'LiqPay поверне кошти з наступних оплат',
      facts: [
        ['Сума', refund === undefined ? '?' : uah(refund.amount.amount)],
        ['Платіж', paymentId],
        ['Повернення', refundId],
      ],
      action: overdue
        ? 'Перевірте платіж у кабінеті LiqPay. Якщо покупець уже отримав гроші, натисніть «Підтвердити повернення» на сторінці замовлення: магазин закриє повернення й видасть чек. Якщо ні, зверніться до підтримки LiqPay. Не переказуйте гроші самостійно: покупець може отримати їх двічі.'
        : 'LiqPay прийняв повернення, але виплатить його з грошей за наступні оплати, тож покупець отримає кошти пізніше. Повернення завершиться, коли LiqPay це підтвердить. Не переказуйте гроші самостійно: покупець отримає їх двічі.',
    });
  }
}

const RECEIPT_KINDS: Readonly<Record<string, string>> = {
  sale: 'чек продажу',
  return: 'чек повернення',
};

/** A fiscal receipt failed for good (`fiscal_receipt.failed`, ADR 0021). */
@Injectable()
export class FiscalReceiptFailedAlertJob implements JobHandler<
  EventEnvelope<FiscalReceiptEventPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_fiscal_receipt_failed';
  readonly consumes = fiscalReceiptFailed;
  readonly schema = envelopeSchema(fiscalReceiptFailed);

  constructor(
    @Inject(StaffAlerts) private readonly alerts: StaffAlerts,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async handle(data: EventEnvelope<FiscalReceiptEventPayload>): Promise<void> {
    const { paymentId } = data.payload;
    const payment =
      typeof paymentId === 'string' ? await this.payments.paymentForReceipt(paymentId) : undefined;
    // Cash on delivery: its draft is refused when the waybill is made, long before the money.
    const notDue = payment !== undefined && payment.status !== 'succeeded';
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Фіскальний чек не видано',
      facts: [
        ['Чек', RECEIPT_KINDS[data.payload.kind] ?? data.payload.kind],
        ['Причина', data.payload.reason],
        ['Запис', data.payload.receiptId],
      ],
      action: notDue ? RECEIPT_ADVICE.notDue : RECEIPT_ADVICE.byHand,
    });
  }
}

/**
 * The morning report of receipts still missing (`fiscal_receipt.overdue`, #472): one email for all
 * of them. It must say which ones staff may issue by hand: the shop still sends the others.
 */
@Injectable()
export class FiscalReceiptsOverdueAlertJob implements JobHandler<
  EventEnvelope<FiscalReceiptsOverduePayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_fiscal_receipts_overdue';
  readonly consumes = fiscalReceiptsOverdue;
  readonly schema = envelopeSchema(fiscalReceiptsOverdue);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<FiscalReceiptsOverduePayload>): Promise<void> {
    const { total, receipts } = data.payload;
    await this.alerts.send(data.eventId, null, {
      title: 'Досі не видано фіскальні чеки',
      facts: [
        ['Чеків', String(total)],
        ...receipts.map(
          (receipt) =>
            [
              receipt.orderNumber === null
                ? 'Замовлення ?'
                : `Замовлення №${String(receipt.orderNumber)}`,
              `${RECEIPT_KINDS[receipt.kind] ?? receipt.kind}, ${receipt.givenUp ? 'видайте вручну' : 'магазин ще пробує'} (${receipt.reason})`,
            ] as const,
        ),
        ...(total > receipts.length
          ? ([['…', `ще ${String(total - receipts.length)}`]] as const)
          : []),
      ],
      action:
        'Перевірте касу, зміну і касира в кабінеті Checkbox. Чеки з позначкою «магазин ще пробує» не видавайте вручну: магазин видасть їх сам, інакше чеків буде два. Чеки з позначкою «видайте вручну» магазин більше не надсилатиме: видайте їх і запишіть номер у замовленні кнопкою «Чек видано вручну». Інструкція: docs/runbooks/money-problems.md.',
    });
  }
}

/**
 * Nova Poshta may hold a waybill the shop has no record of (`shipment.needs_check`, ADR 0020):
 * staff look in the cabinet so the parcel does not go out on two waybills.
 */
@Injectable()
export class ShipmentNeedsCheckAlertJob implements JobHandler<
  EventEnvelope<ShipmentCheckEventPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_shipment_needs_check';
  readonly consumes = shipmentNeedsCheck;
  readonly schema = envelopeSchema(shipmentNeedsCheck);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<ShipmentCheckEventPayload>): Promise<void> {
    const { reason, waybillNumber } = data.payload;
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Перевірте накладну в кабінеті Нової пошти',
      facts: [
        [
          'Причина',
          reason === 'outcome_unknown'
            ? 'Нова пошта не відповіла вчасно на створення накладної'
            : 'накладну створено двічі',
        ],
        ['Зайва накладна', waybillNumber ?? '?'],
        ['Відправлення', data.payload.shipmentId],
      ],
      action:
        reason === 'outcome_unknown'
          ? 'Знайдіть накладні цього замовлення в кабінеті Нової пошти і видаліть їх, потім видаліть відправлення в адмінці та створіть нове.'
          : 'Видаліть зайву накладну в кабінеті Нової пошти; відправлення в адмінці має свою.',
    });
  }
}

/** No waybill for an order, and nobody saw it fail (`shipment.failed`, #470 S1). */
@Injectable()
export class ShipmentFailedAlertJob implements JobHandler<
  EventEnvelope<ShipmentFailedEventPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_shipment_failed';
  readonly consumes = shipmentFailed;
  readonly schema = envelopeSchema(shipmentFailed);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<ShipmentFailedEventPayload>): Promise<void> {
    const refused = data.payload.reason === 'refused';
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Накладну не створено',
      facts: [
        ['Причина', refused ? 'Нова пошта не прийняла дані' : 'Нова пошта не відповідала добу'],
        ['Відправлення', data.payload.shipmentId],
      ],
      action: refused
        ? 'Відкрийте замовлення в адмінці: у розділі «Накладна» вказано, що не так. Виправте дані посилки та створіть накладну ще раз.'
        : 'Магазин більше не пробує. Відкрийте замовлення в адмінці та створіть накладну ще раз.',
    });
  }
}
