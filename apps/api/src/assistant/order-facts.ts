import { CLOSED_ORDER_STATUSES, orderProblems } from '@shop/contracts';
import type { AdminOrder, AdminOrderAction, Measure } from '@shop/contracts';
import { ADMIN_NAMES } from '@shop/staff-guide';
import type { AdminNames, GuideLanguage } from '@shop/staff-guide';

import {
  formatKyivTime,
  formatLineQuantity,
  formatMoney,
} from '../notifications/templates/format.js';

/**
 * What the helper may know about an order (ADR 0038), in the words staff see. Everything is picked
 * by hand, and only the admin's names are in the person's language: never the customer, the address, Nova Poshta's texts, which can name a place, or
 * anything a person typed, such as the reason for a cancel.
 */
export function orderFacts(order: AdminOrder, language: GuideLanguage): string {
  const names = ADMIN_NAMES[language];
  const { shipment } = order;
  const lines = [
    `Замовлення №${String(order.number)}, сторінка: ${orderAddress(order.number)}`,
    `Статус: «${names.orderStatus[order.status]}»`,
    `Оформлено: ${time(order.placedAt)}`,
    `Спосіб оплати: «${names.paymentMethod[order.paymentMethod]}»`,
    `Сума: ${money(order.total)}`,
    order.paymentDueAt !== null && `Без оплати скасується: ${time(order.paymentDueAt)}`,
    ...order.payments.map(
      (payment) =>
        `Оплата від ${time(payment.createdAt)}: ${paymentState(payment, order, names)}, ${money(payment.amount)}${payment.excessReason === null ? '' : ' (зайва)'}`,
    ),
    ...order.refunds.map(
      (refund) =>
        `Повернення коштів: ${refundState(refund, names)}, ${money(refund.amount)}, ${refund.method === 'provider' ? 'на картку' : 'банківським переказом'}`,
    ),
    ...order.receipts.map(
      (receipt) =>
        `${names.receiptKind[receipt.kind]}: ${receipt.recordedAt === null ? names.receiptStatus[receipt.status] : names.issuedByHand}`,
    ),
    shipment === null
      ? 'Накладна: немає'
      : `Накладна: ${names.waybillStatus[shipment.status]}${shipment.waybillNumber === null ? '' : `, № ${shipment.waybillNumber}`}`,
    ...(shipment?.status === 'failed'
      ? shipment.errorCodes.map((code) => carrierError(code, names))
      : []),
    'Товари:',
    ...order.items.map(
      (item) =>
        `- ${item.kind === 'sample' ? 'Зразок: ' : ''}${item.name} (${item.sku}), ${quantity(item.measure, item.quantity)}, ${money(item.lineTotal)}`,
    ),
    'Історія:',
    ...order.timeline.map((step) => `- ${time(step.at)}: «${names.orderStatus[step.status]}»`),
    `Потребує уваги: ${listed(
      orderProblems(order).map((problem) => names.problems[problem]),
      'нічого',
    )}`,
    `Кнопки, які зараз є для цього замовлення (крім блокування оплати при отриманні): ${listed(
      order.allowedActions.map((action) => buttonOf(action, order, names)),
      'жодної',
    )}`,
  ];
  return lines.filter((line) => line !== false).join('\n');
}

/** The list searched for this number: the order's own address has its ID, which stays here. */
export function orderAddress(number: number): string {
  return `/orders?q=${String(number)}`;
}

/** `3 шт.`, or `1,3 м` of fabric. */
export function quantity(measure: Measure, amount: number): string {
  return measure === 'piece' ? `${String(amount)} шт.` : formatLineQuantity(measure, amount, 'uk');
}

/** Cash on delivery has not "begun": it waits for the parcel, as the order's page says. */
function paymentState(
  payment: AdminOrder['payments'][number],
  order: AdminOrder,
  names: AdminNames,
): string {
  if (payment.method !== 'cod' || payment.status !== 'created') {
    return names.paymentStatus[payment.status];
  }
  return CLOSED_ORDER_STATUSES.includes(order.status) ? names.codNeverPaid : names.codWaiting;
}

function refundState({ method, status }: AdminOrder['refunds'][number], names: AdminNames): string {
  return method === 'bank_transfer' && status === 'pending'
    ? names.transferWaiting
    : names.refundStatus[status];
}

/** The same action has another name when a waybill is lost or unconfirmed, or LiqPay pays late. */
function buttonOf(
  action: AdminOrderAction,
  { shipment, refunds }: AdminOrder,
  { buttons }: AdminNames,
): string {
  if (action === 'delete_shipment' && shipment?.status === 'needs_check') {
    return buttons.shipment_checked;
  }
  if (action === 'delete_shipment' && shipment?.status === 'lost') return buttons.shipment_lost;
  const refund = refunds.find(({ recordable }) => recordable);
  if (action === 'record_refund' && refund?.method === 'provider') return buttons.confirm_refund;
  return buttons[action];
}

function carrierError(code: string, { waybillErrors }: AdminNames): string {
  const errors: Readonly<Partial<Record<string, string>>> = waybillErrors;
  return `Причина від Нової пошти: ${errors[code] ?? `код ${code}`}`;
}

function listed(names: readonly string[], none: string): string {
  return names.length === 0 ? none : names.map((name) => `«${name}»`).join(', ');
}

function time(iso: string): string {
  return formatKyivTime(iso, 'uk');
}

function money({ amount, currency }: AdminOrder['total']): string {
  return formatMoney(amount, currency, 'uk');
}
