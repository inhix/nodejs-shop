import { lineName } from '../../orders/line-name.js';
import type { OrderEmailContext } from '../order-emails.service.js';
import {
  escapeHtml,
  formatKyivTime,
  formatLineQuantity,
  formatMoney,
  greeting,
  htmlLayout,
} from './format.js';
import type { RenderedEmail } from './format.js';

export type OrderPlacedInput = OrderEmailContext;

const TEXT = {
  uk: {
    subject: (number: number) => `Замовлення №${String(number)} прийнято`,
    received: (number: number) => `Ми отримали ваше замовлення №${String(number)}.`,
    items: 'Товари',
    subtotal: 'Сума',
    discount: 'Знижка',
    shipping: 'Доставка',
    total: 'Разом',
    delivery: 'Доставка Новою поштою',
    note: 'Ваш коментар',
    payCard: (due: string) => `Оплатіть замовлення карткою до ${due}, інакше його буде скасовано.`,
    paidCard: 'Оплату карткою отримано.',
    cod: 'Оплата при отриманні у Новій пошті.',
    view: 'Переглянути замовлення',
    guestNoToken:
      'Відкрийте посилання в тому браузері, де ви оформили замовлення, або напишіть нам у відповідь на цей лист.',
    thanks: 'Дякуємо за покупку!',
  },
  en: {
    subject: (number: number) => `Order No. ${String(number)} received`,
    received: (number: number) => `We have received your order No. ${String(number)}.`,
    items: 'Items',
    subtotal: 'Subtotal',
    discount: 'Discount',
    shipping: 'Shipping',
    total: 'Total',
    delivery: 'Delivery by Nova Poshta',
    note: 'Your note',
    payCard: (due: string) => `Please pay by card before ${due}, or the order will be cancelled.`,
    paidCard: 'Your card payment has been received.',
    cod: 'Pay on collection at Nova Poshta.',
    view: 'View your order',
    guestNoToken:
      'Open the link in the browser you ordered from, or reply to this email and we will help.',
    thanks: 'Thank you for your order!',
  },
  ru: {
    subject: (number: number) => `Заказ №${String(number)} принят`,
    received: (number: number) => `Мы получили ваш заказ №${String(number)}.`,
    items: 'Товары',
    subtotal: 'Сумма',
    discount: 'Скидка',
    shipping: 'Доставка',
    total: 'Итого',
    delivery: 'Доставка Новой почтой',
    note: 'Ваш комментарий',
    payCard: (due: string) => `Оплатите заказ картой до ${due}, иначе он будет отменён.`,
    paidCard: 'Оплата картой получена.',
    cod: 'Оплата при получении в Новой почте.',
    view: 'Посмотреть заказ',
    guestNoToken:
      'Откройте ссылку в том браузере, где вы оформили заказ, или напишите нам в ответ на это письмо.',
    thanks: 'Спасибо за покупку!',
  },
} as const;

/** The order confirmation (`order.placed`, ADR 0023). */
export function renderOrderPlaced(input: OrderPlacedInput): RenderedEmail {
  const { order, locale } = input;
  const t = TEXT[locale];
  const money = (value: { amount: number; currency: string }) =>
    formatMoney(value.amount, value.currency, locale);
  const payment =
    order.paymentMethod === 'cod'
      ? t.cod
      : order.paymentDueAt !== null && order.status === 'pending_payment'
        ? t.payCard(formatKyivTime(order.paymentDueAt, locale))
        : t.paidCard;
  const totals: [string, string][] = [[t.subtotal, money(order.subtotal)]];
  if (order.discount.amount > 0) totals.push([t.discount, `−${money(order.discount)}`]);
  if (order.shipping.amount > 0) totals.push([t.shipping, money(order.shipping)]);
  totals.push([t.total, money(order.total)]);
  const delivery =
    order.delivery === null ? null : `${order.delivery.name}, ${order.delivery.city}`;

  const text = [
    greeting(locale, input.firstName),
    '',
    t.received(order.number),
    '',
    `${t.items}:`,
    ...order.items.map(
      (item) =>
        `- ${lineName(item, locale)} ${formatLineQuantity(item.measure, item.quantity, locale)}: ${money(item.lineTotal)}`,
    ),
    '',
    ...totals.map(([label, value]) => `${label}: ${value}`),
    '',
    ...(delivery === null ? [] : [`${t.delivery}: ${delivery}`, '']),
    ...(input.customerNote === null ? [] : [`${t.note}: ${input.customerNote}`, '']),
    payment,
    '',
    `${t.view}: ${input.orderUrl}`,
    ...(input.guestWithoutToken ? [t.guestNoToken] : []),
    '',
    t.thanks,
  ].join('\n');

  const rows = order.items
    .map(
      (item) =>
        `<tr><td style="padding: 4px 0;">${escapeHtml(lineName(item, locale))} ${escapeHtml(formatLineQuantity(item.measure, item.quantity, locale))}</td><td style="padding: 4px 0; text-align: right;">${escapeHtml(money(item.lineTotal))}</td></tr>`,
    )
    .join('\n');
  const totalRows = totals
    .map(
      ([label, value], index) =>
        `<tr${index === totals.length - 1 ? ' style="font-weight: bold;"' : ''}><td style="padding: 4px 0;">${escapeHtml(label)}</td><td style="padding: 4px 0; text-align: right;">${escapeHtml(value)}</td></tr>`,
    )
    .join('\n');
  const html = htmlLayout(
    locale,
    t.subject(order.number),
    `<p>${escapeHtml(greeting(locale, input.firstName))}</p>
<p>${escapeHtml(t.received(order.number))}</p>
<table style="width: 100%; border-collapse: collapse;">
${rows}
${totalRows}
</table>
${delivery === null ? '' : `<p>${escapeHtml(t.delivery)}: ${escapeHtml(delivery)}</p>`}
${input.customerNote === null ? '' : `<p style="white-space: pre-wrap;">${escapeHtml(t.note)}: ${escapeHtml(input.customerNote)}</p>`}
<p>${escapeHtml(payment)}</p>
<p><a href="${escapeHtml(input.orderUrl)}">${escapeHtml(t.view)}</a></p>
${input.guestWithoutToken ? `<p>${escapeHtml(t.guestNoToken)}</p>` : ''}
<p>${escapeHtml(t.thanks)}</p>`,
  );
  return { subject: t.subject(order.number), text, html };
}
