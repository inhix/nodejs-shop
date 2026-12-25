import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { shipmentLost, shipmentTrackingStopped } from '../shipping/shipping.events.js';
import type {
  ParcelEventPayload,
  TrackingStoppedEventPayload,
} from '../shipping/shipping.events.js';
import { StaffAlerts } from './staff-alerts.service.js';

/** Nova Poshta reports the parcel destroyed (`shipment.lost`, #433 R2). */
@Injectable()
export class ParcelLostAlertJob implements JobHandler<EventEnvelope<ParcelEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_parcel_lost';
  readonly consumes = shipmentLost;
  readonly schema = envelopeSchema(shipmentLost);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<ParcelEventPayload>): Promise<void> {
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Нова пошта втратила посилку',
      facts: [
        ['Код статусу Нової пошти', data.payload.carrierStatusCode],
        ['Відправлення', data.payload.shipmentId],
      ],
      action:
        'Зверніться до Нової пошти за номером накладної та попередьте покупця. Потім натисніть «Закрити посилку» на сторінці замовлення: якщо покупець платив карткою, магазин сам поверне гроші. Якщо такої кнопки немає, замовлення ще збирається: видаліть накладну, а втрачений товар спишіть зі складу.',
    });
  }
}

const STOPPED: Readonly<Record<TrackingStoppedEventPayload['reason'], string>> = {
  too_long: 'доставка не завершилася понад 60 днів',
  waybill_gone: 'Нова пошта більше не знаходить накладну',
};

/** Tracking gave up on a parcel (`shipment.tracking_stopped`, #433 R2): only staff can end it. */
@Injectable()
export class TrackingStoppedAlertJob implements JobHandler<
  EventEnvelope<TrackingStoppedEventPayload>
> {
  readonly queue = 'notifications';
  readonly name = 'notifications.alert_tracking_stopped';
  readonly consumes = shipmentTrackingStopped;
  readonly schema = envelopeSchema(shipmentTrackingStopped);

  constructor(@Inject(StaffAlerts) private readonly alerts: StaffAlerts) {}

  async handle(data: EventEnvelope<TrackingStoppedEventPayload>): Promise<void> {
    await this.alerts.send(data.eventId, data.payload.orderId, {
      title: 'Магазин більше не відстежує посилку',
      facts: [
        ['Причина', STOPPED[data.payload.reason]],
        ['Відправлення', data.payload.shipmentId],
      ],
      action:
        'Дізнайтеся в Нової пошти, де посилка. Якщо покупець її не отримав і вже не отримає, натисніть «Закрити посилку» на сторінці замовлення. Якщо отримав, не закривайте: інакше магазин поверне гроші за оплату карткою. Якщо кнопки немає, посилку так і не передали Новій пошті: видаліть накладну.',
    });
  }
}
