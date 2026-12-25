import type { OrderEmailContext } from '../order-emails.service.js';
import { escapeHtml, formatMoney, greeting, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

/** Words every order update shares. */
const COMMON = {
  uk: {
    view: 'Переглянути замовлення',
    guestNoToken:
      'Відкрийте посилання в тому браузері, де ви оформили замовлення, або напишіть нам у відповідь на цей лист.',
    thanks: 'Дякуємо, що обрали нас!',
  },
  en: {
    view: 'View your order',
    guestNoToken:
      'Open the link in the browser you ordered from, or reply to this email and we will help.',
    thanks: 'Thank you for shopping with us!',
  },
} as const;

/** Greeting, the update's paragraphs, the order link and a sign-off, as text and HTML. */
function orderUpdate(
  context: OrderEmailContext,
  subject: string,
  paragraphs: readonly string[],
): RenderedEmail {
  const t = COMMON[context.locale];
  const text = [
    greeting(context.locale, context.firstName),
    '',
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    `${t.view}: ${context.orderUrl}`,
    ...(context.guestWithoutToken ? [t.guestNoToken] : []),
    '',
    t.thanks,
  ].join('\n');
  const html = htmlLayout(
    context.locale,
    subject,
    [
      `<p>${escapeHtml(greeting(context.locale, context.firstName))}</p>`,
      ...paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`),
      `<p><a href="${escapeHtml(context.orderUrl)}">${escapeHtml(t.view)}</a></p>`,
      ...(context.guestWithoutToken ? [`<p>${escapeHtml(t.guestNoToken)}</p>`] : []),
      `<p>${escapeHtml(t.thanks)}</p>`,
    ].join('\n'),
  );
  return { subject, text, html };
}

const money = (context: OrderEmailContext, amount: number) =>
  formatMoney(amount, context.order.total.currency, context.locale);

/** `order.paid`: the payment arrived; Checkbox emails the fiscal receipt itself (#265). */
export function renderOrderPaid(context: OrderEmailContext): RenderedEmail {
  const { number } = context.order;
  const total = money(context, context.order.total.amount);
  return context.locale === 'uk'
    ? orderUpdate(context, `Оплату замовлення №${String(number)} отримано`, [
        `Ми отримали оплату ${total} за замовлення №${String(number)} і готуємо його до відправлення.`,
        'Фіскальний чек надійде окремим листом.',
      ])
    : orderUpdate(context, `Payment for order No. ${String(number)} received`, [
        `We have received your payment of ${total} for order No. ${String(number)} and are getting it ready to ship.`,
        'Your fiscal receipt will arrive in a separate email.',
      ]);
}

/** `order.confirmed`: a card order is now paid for on collection (#476 U8). */
export function renderOrderSwitchedToCod(context: OrderEmailContext): RenderedEmail {
  const { number } = context.order;
  const total = money(context, context.order.total.amount);
  return context.locale === 'uk'
    ? orderUpdate(context, `Замовлення №${String(number)}: оплата при отриманні`, [
        `Ви обрали оплату при отриманні для замовлення №${String(number)}. Платити карткою на сайті більше не потрібно, а строк оплати з попереднього листа вже не діє.`,
        `Сума до сплати: ${total}. Сплатіть її готівкою або карткою у відділенні Нової пошти, коли забиратимете посилку.`,
        'Доставка оплачується окремо, за тарифами Нової пошти.',
      ])
    : orderUpdate(context, `Order No. ${String(number)}: pay on collection`, [
        `You chose to pay for order No. ${String(number)} on collection. You no longer need to pay by card on our site, and the payment deadline in our earlier email no longer applies.`,
        `Amount to pay: ${total}. Pay it in cash or by card at the Nova Poshta branch when you collect the parcel.`,
        "Delivery is paid separately, at Nova Poshta's rates.",
      ]);
}

/** `order.shipped`: Nova Poshta has the parcel. */
export function renderOrderShipped(
  context: OrderEmailContext,
  waybillNumber: string | null,
): RenderedEmail {
  const { number, delivery } = context.order;
  const point = delivery === null ? null : `${delivery.name}, ${delivery.city}`;
  if (context.locale === 'uk') {
    return orderUpdate(context, `Замовлення №${String(number)} в дорозі`, [
      `Ми передали замовлення №${String(number)} Новій пошті.`,
      ...(waybillNumber === null ? [] : [`Номер накладної: ${waybillNumber}`]),
      ...(point === null ? [] : [`Пункт отримання: ${point}`]),
      'Нова пошта надішле SMS, коли посилка прибуде.',
    ]);
  }
  return orderUpdate(context, `Order No. ${String(number)} is on its way`, [
    `We have handed order No. ${String(number)} to Nova Poshta.`,
    ...(waybillNumber === null ? [] : [`Waybill number: ${waybillNumber}`]),
    ...(point === null ? [] : [`Pickup point: ${point}`]),
    'Nova Poshta will text you when the parcel arrives.',
  ]);
}

/**
 * The order is cancelled (`order.cancelled`, or a paid order's `order.refund_pending` after a
 * cancel). Staff's own reason is internal and never shown (#265, decision 3).
 */
export function renderOrderCancelled(context: OrderEmailContext): RenderedEmail {
  const { number } = context.order;
  const refundComing = isRefundComing(context);
  const total = money(context, context.order.total.amount);
  if (context.locale === 'uk') {
    return orderUpdate(context, `Замовлення №${String(number)} скасовано`, [
      `Замовлення №${String(number)} скасовано.`,
      ...(refundComing ? [refundComingUk(total)] : []),
    ]);
  }
  return orderUpdate(context, `Order No. ${String(number)} cancelled`, [
    `Order No. ${String(number)} has been cancelled.`,
    ...(refundComing ? [refundComingEn(total)] : []),
  ]);
}

/** A delivered or refused parcel is back with the shop (`order.refund_pending`). */
export function renderReturnReceived(context: OrderEmailContext): RenderedEmail {
  const { number } = context.order;
  const refundComing = isRefundComing(context);
  const total = money(context, context.order.total.amount);
  return context.locale === 'uk'
    ? orderUpdate(context, `Повернення замовлення №${String(number)}`, [
        `Ми отримали повернення замовлення №${String(number)}.`,
        ...(refundComing ? [refundComingUk(total)] : []),
      ])
    : orderUpdate(context, `Return of order No. ${String(number)}`, [
        `We have received the return of order No. ${String(number)}.`,
        ...(refundComing ? [refundComingEn(total)] : []),
      ]);
}

/** Staff closed the parcel (#433 R2): lost, or not followed to its end, so nothing "came back". */
export function renderParcelUndelivered(context: OrderEmailContext): RenderedEmail {
  const { number } = context.order;
  const refundComing = isRefundComing(context);
  const total = money(context, context.order.total.amount);
  return context.locale === 'uk'
    ? orderUpdate(context, `Замовлення №${String(number)} не доставлено`, [
        `На жаль, посилку із замовленням №${String(number)} не вдалося доставити.`,
        ...(refundComing ? [refundComingUk(total)] : []),
      ])
    : orderUpdate(context, `Order No. ${String(number)} was not delivered`, [
        `Unfortunately, the parcel with order No. ${String(number)} could not be delivered.`,
        ...(refundComing ? [refundComingEn(total)] : []),
      ]);
}

/** `order.refunded`: the money is back. How depends on how it was paid. */
export function renderOrderRefunded(
  context: OrderEmailContext,
  refund: { readonly amount: number; readonly method: 'provider' | 'bank_transfer' },
): RenderedEmail {
  const { number } = context.order;
  const amount = money(context, refund.amount);
  if (context.locale === 'uk') {
    return orderUpdate(context, `Кошти за замовлення №${String(number)} повернено`, [
      refund.method === 'provider'
        ? `Ми повернули ${amount} на картку, якою ви оплатили замовлення №${String(number)}.`
        : `Ми повернули ${amount} за замовлення №${String(number)} банківським переказом.`,
      'Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.',
    ]);
  }
  return orderUpdate(context, `Refund for order No. ${String(number)}`, [
    refund.method === 'provider'
      ? `We have refunded ${amount} to the card you paid for order No. ${String(number)} with.`
      : `We have refunded ${amount} for order No. ${String(number)} by bank transfer.`,
    'Your bank may take a few days to show it.',
  ]);
}

/**
 * A payment the order could not use (`payment.excess`, #433 R9): the shop returns it at once, and
 * the customer would otherwise only get two receipts without a word why.
 */
export function renderExcessPayment(
  context: OrderEmailContext,
  payment: { readonly amount: number; readonly reason: string | null },
): RenderedEmail {
  const { number } = context.order;
  const amount = money(context, payment.amount);
  const why = excessCause(context, payment.reason);
  if (context.locale === 'uk') {
    const reason = {
      duplicate: 'його вже було оплачено раніше',
      cancelled: 'його вже скасовано',
      cod: 'для нього вже обрано оплату при отриманні',
      other: 'не змогли зарахувати цю оплату',
    }[why];
    return orderUpdate(context, `Повертаємо оплату за замовлення №${String(number)}`, [
      `Ми отримали ${amount} за замовлення №${String(number)}, але ${reason}.`,
      'Повертаємо всю суму на картку, якою ви платили. Робити нічого не потрібно. Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.',
      'Ви отримаєте два фіскальні чеки: про оплату і про повернення.',
    ]);
  }
  const reason = {
    duplicate: 'the order had already been paid',
    cancelled: 'the order had already been cancelled',
    cod: 'the order had already been switched to cash on delivery',
    other: 'we could not use this payment',
  }[why];
  return orderUpdate(context, `We are returning your payment for order No. ${String(number)}`, [
    `We received ${amount} for order No. ${String(number)}, but ${reason}.`,
    'We are returning the full amount to the card you paid with. You do not need to do anything. Your bank may take a few days to show it.',
    'You will get two fiscal receipts: one for the payment and one for the refund.',
  ]);
}

function excessCause(context: OrderEmailContext, reason: string | null) {
  if (reason === 'duplicate') return 'duplicate';
  if (context.order.status === 'cancelled') return 'cancelled';
  return context.order.paymentMethod === 'cod' ? 'cod' : 'other';
}

/** From the order as it is now: once refunded, "we will refund" is no longer true. */
function isRefundComing(context: OrderEmailContext): boolean {
  return context.order.status === 'refund_pending';
}

/** No promised number of days: banks differ (#265, decision 4). */
function refundComingUk(total: string): string {
  return `Ми повернемо ${total}. Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.`;
}

function refundComingEn(total: string): string {
  return `We will refund ${total}. Your bank may take a few days to show it.`;
}
