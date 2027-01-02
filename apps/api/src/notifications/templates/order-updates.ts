import type { OrderEmailContext } from '../order-emails.service.js';
import { formatMoney, greeting } from './format.js';
import type { RenderedEmail } from './format.js';
import { button, customerEmail, paragraph, rows, smallPrint } from './layout.js';
import { orderLines } from './order-lines.js';
import { ORDER_UPDATE_TEXTS } from './order-update-texts.js';
import type { ExcessCause, OrderUpdate, OrderUpdateTexts } from './order-update-texts.js';

/**
 * Greeting, the update's paragraphs and any `more`, the order link, what was ordered (without prices)
 * and a sign-off, as text and HTML.
 */
function orderUpdate(
  context: OrderEmailContext,
  { subject, paragraphs, listItems = true }: OrderUpdate & { readonly listItems?: boolean },
  ...more: readonly string[]
): RenderedEmail {
  const t = ORDER_UPDATE_TEXTS[context.locale];
  const all = [...paragraphs, ...more];
  const lines = listItems ? orderLines(context) : [];
  const hello = greeting(context.locale, context.firstName);
  return customerEmail(context.frame, context.locale, {
    subject,
    text: [
      hello,
      '',
      ...all.flatMap((text) => [text, '']),
      `${t.view}: ${context.orderUrl}`,
      ...(context.guestWithoutToken ? [t.guestNoToken] : []),
      '',
      ...(listItems ? [`${t.items}:`, ...lines.map(({ label }) => `- ${label}`), ''] : []),
      t.thanks,
    ],
    html: [
      paragraph(hello),
      ...all.map(paragraph),
      button(context.orderUrl, t.view),
      ...(context.guestWithoutToken ? [smallPrint(t.guestNoToken)] : []),
      ...(listItems ? [rows(lines.map(({ label, photo }) => ({ label, photo })))] : []),
      paragraph(t.thanks),
    ],
  });
}

const money = (context: OrderEmailContext, amount: number) =>
  formatMoney(amount, context.order.total.currency, context.locale);

const textsOf = (context: OrderEmailContext): OrderUpdateTexts =>
  ORDER_UPDATE_TEXTS[context.locale];

/** `order.paid`: the payment arrived; Checkbox emails the fiscal receipt itself (#265). */
export function renderOrderPaid(context: OrderEmailContext): RenderedEmail {
  const { number, total } = context.order;
  return orderUpdate(context, textsOf(context).paid(number, money(context, total.amount)));
}

/** `order.confirmed`: a card order is now paid for on collection (#476 U8). */
export function renderOrderSwitchedToCod(context: OrderEmailContext): RenderedEmail {
  const { number, total } = context.order;
  return orderUpdate(context, textsOf(context).switchedToCod(number, money(context, total.amount)));
}

/** `order.shipped`: Nova Poshta has the parcel. */
export function renderOrderShipped(
  context: OrderEmailContext,
  waybillNumber: string | null,
): RenderedEmail {
  const t = textsOf(context);
  const { number, delivery } = context.order;
  return orderUpdate(
    context,
    t.shipped(number),
    ...(waybillNumber === null ? [] : [t.waybill(waybillNumber)]),
    ...(delivery === null ? [] : [t.pickupPoint(`${delivery.name}, ${delivery.city}`)]),
    t.smsComing,
  );
}

/**
 * The order is cancelled (`order.cancelled`, or a paid order's `order.refund_pending` after a
 * cancel). Staff's own reason is internal and never shown (#265, decision 3).
 */
export function renderOrderCancelled(context: OrderEmailContext): RenderedEmail {
  const update = textsOf(context).cancelled(context.order.number);
  return orderUpdate(context, update, ...refundComing(context));
}

/** A delivered or refused parcel is back with the shop (`order.refund_pending`). */
export function renderReturnReceived(context: OrderEmailContext): RenderedEmail {
  const update = textsOf(context).returned(context.order.number);
  return orderUpdate(context, update, ...refundComing(context));
}

/** Staff closed the parcel (#433 R2): lost, or not followed to its end, so nothing "came back". */
export function renderParcelUndelivered(context: OrderEmailContext): RenderedEmail {
  const update = textsOf(context).undelivered(context.order.number);
  return orderUpdate(context, update, ...refundComing(context));
}

/** `order.refunded`: the money is back. How depends on how it was paid. */
export function renderOrderRefunded(
  context: OrderEmailContext,
  refund: { readonly amount: number; readonly method: 'provider' | 'bank_transfer' },
): RenderedEmail {
  const amount = money(context, refund.amount);
  return orderUpdate(
    context,
    textsOf(context).refunded(context.order.number, amount, refund.method),
  );
}

/**
 * A payment the order could not use (`payment.excess`, #433 R9): the shop returns it at once, and
 * the customer would otherwise only get two receipts without a word why.
 */
export function renderExcessPayment(
  context: OrderEmailContext,
  payment: { readonly amount: number; readonly reason: string | null },
): RenderedEmail {
  const amount = money(context, payment.amount);
  const cause = excessCause(context, payment.reason);
  const update = textsOf(context).excess(context.order.number, amount, cause);
  // Only the payment goes back: a list of the goods would read as if they did.
  return orderUpdate(context, { ...update, listItems: false });
}

function excessCause(context: OrderEmailContext, reason: string | null): ExcessCause {
  if (reason === 'duplicate') return 'duplicate';
  if (context.order.status === 'cancelled') return 'cancelled';
  return context.order.paymentMethod === 'cod' ? 'cod' : 'other';
}

/** From the order as it is now: once refunded, "we will refund" is no longer true. */
function refundComing(context: OrderEmailContext): string[] {
  if (context.order.status !== 'refund_pending') return [];
  return [textsOf(context).refundComing(money(context, context.order.total.amount))];
}
