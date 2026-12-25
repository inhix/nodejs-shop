import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { ProviderUpdate } from '../payment-provider.js';

/**
 * LiqPay's payment data (callback `data`, or a status answer) as provider-neutral updates
 * (docs/vendor/liqpay/checkout.md, ADR 0019; #177).
 */

/** Kopiykas as LiqPay's decimal hryvnias: `734` → `"7.34"`. Never through floating point. */
export function toHryvnias(kopiykas: number): string {
  if (!Number.isSafeInteger(kopiykas) || kopiykas < 0) {
    throw new Error(`Not an amount in kopiykas: ${String(kopiykas)}`);
  }
  return `${String(Math.trunc(kopiykas / 100))}.${String(kopiykas % 100).padStart(2, '0')}`;
}

/**
 * LiqPay's decimal hryvnias as kopiykas, exactly: `7.34` → `734` (`4.35 * 100` would be
 * `434.99999999999994`). Undefined for anything that is not a plain amount with at most 2 decimals.
 */
export function toKopiykas(amount: number | string): number | undefined {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (match === null) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/**
 * LiqPay's dates are documented only as "String". Accepted: milliseconds since the epoch (a
 * number or digits) or `YYYY-MM-DD HH:mm:ss` in UTC, the format of `expired_date`.
 */
export function liqpayDate(value: number | string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number' || /^\d{10,}$/.test(value)) {
    const date = new Date(Number(value));
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value);
  if (match === null) return undefined;
  const date = new Date(`${match[1] ?? ''}T${match[2] ?? ''}Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** `expired_date`: when the payment page stops taking payment, UTC (LiqPay's docs). */
export function liqpayDeadline(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

const dateSchema = z.union([z.number(), z.string().max(40)]).optional();

/** Only what we act on is required; other fields pass through and are filtered on storing. */
export const liqpayPaymentSchema = z.looseObject({
  order_id: z.string().min(1).max(255),
  payment_id: z.union([z.number(), z.string().max(40)]).optional(),
  status: z.string().min(1).max(40),
  amount: z.union([z.number(), z.string().max(40)]),
  currency: z.string().min(1).max(10),
  public_key: z.string().optional(),
  create_date: dateSchema,
  end_date: dateSchema,
  err_code: z.string().max(100).optional(),
  // Read only for a reversal: anything here must not make a payment unreadable.
  refund_amount: z.unknown().optional(),
  wait_amount: z.unknown().optional(),
});

export type LiqpayPayment = z.infer<typeof liqpayPaymentSchema>;

/** LiqPay statuses → ours, as ADR 0019's table says. Anything else is recorded, not acted on. */
const STATUS: Readonly<Record<string, ProviderUpdate['status']>> = {
  success: 'succeeded',
  // "Successful; credited in the daily settlement": the customer has paid (ADR 0019).
  wait_compensation: 'succeeded',
  failure: 'failed',
  error: 'failed',
  // Declined, and the customer may try again on the same page (sandbox, #149). Not in the
  // docs' list and sent with no callback: reconciliation finds it. Failed, so the decline is
  // recorded (customers see it once the order view shows payment state, #150); a later success
  // on that page still lands, as reconciliation keeps asking about a failed attempt until its
  // page closes, and `failed` may still become `succeeded`.
  try_again: 'failed',
  reversed: 'reversed',
  processing: 'processing',
  // "Created, waiting for the customer": like monobank `created`, nothing to act on. As
  // `processing` it would block a retry and COD for a customer who only opened the page (#181 Q5).
  prepared: 'ignored',
  invoice_wait: 'processing',
  wait_qr: 'processing',
  wait_sender: 'processing',
  // Money held while LiqPay checks the shop or the payment: staff should know (ADR 0019).
  wait_accept: 'processing',
  wait_secure: 'processing',
};

/** Statuses that need a person to look, logged as warnings (ADR 0019). */
export const LIQPAY_WARNING_STATUSES: ReadonlySet<string> = new Set(['wait_accept', 'wait_secure']);

/**
 * The fields kept in `payment_events`. A list of what to keep, not what to drop: LiqPay's data
 * also carries names, phone, IP, card mask, IBAN and card token (CLAUDE.md), and may add more.
 */
const STORED_FIELDS = new Set([
  'order_id',
  'payment_id',
  'liqpay_order_id',
  'status',
  'action',
  'type',
  'paytype',
  'amount',
  'currency',
  'create_date',
  'end_date',
  'err_code',
  'err_description',
  'version',
  'refund_date_last',
  'refund_amount',
  'wait_amount',
]);

/**
 * `wait_amount`: the refund is paid "за рахунок майбутніх платежів" (out of future payments), so
 * the customer does not have the money yet. Documented as true or false; anything else we cannot
 * read counts as waiting, which at worst tells the customer later than possible (#472 T6).
 */
export function waitsForIncome(waitAmount: unknown): boolean {
  return ![undefined, null, false, 'false'].includes(waitAmount as undefined);
}

/**
 * LiqPay refunds in full or in part, and does not say which status a part leaves. With a
 * `refund_amount`, only the whole amount is a full refund; without one, `reversed` stands. On a
 * paid payment only a readable part counts (#472 T13).
 */
function isPartlyReversed(payment: LiqpayPayment): boolean {
  const refunded = payment.refund_amount;
  if (STATUS[payment.status] === 'succeeded') {
    const part = readableAmount(refunded);
    return part !== undefined && part > 0 && part < (toKopiykas(payment.amount) ?? 0);
  }
  if (payment.status !== 'reversed' || refunded === undefined || refunded === null) return false;
  return readableAmount(refunded) !== toKopiykas(payment.amount);
}

function readableAmount(value: unknown): number | undefined {
  return typeof value === 'number' || typeof value === 'string' ? toKopiykas(value) : undefined;
}

/** A LiqPay payment as an update; undefined when it carries no usable date. */
export function liqpayUpdate(payment: LiqpayPayment): ProviderUpdate | undefined {
  const modifiedAt = liqpayDate(payment.end_date) ?? liqpayDate(payment.create_date);
  if (modifiedAt === undefined) return undefined;
  const partlyReversed = isPartlyReversed(payment);
  const fromFutureIncome = payment.status === 'reversed' && waitsForIncome(payment.wait_amount);
  const status =
    partlyReversed && payment.status === 'reversed'
      ? 'ignored'
      : (STATUS[payment.status] ?? (payment.status.endsWith('_verify') ? 'processing' : 'ignored'));
  return {
    provider: 'liqpay',
    // #177, decision 1: our payment ID, which LiqPay calls `order_id`.
    providerRef: payment.order_id,
    status,
    partlyReversed,
    ...(fromFutureIncome && { fromFutureIncome }),
    modifiedAt,
    // An unreadable amount matches no payment: a success with it is flagged, never paid.
    amount: toKopiykas(payment.amount) ?? -1,
    currency: payment.currency,
    failureReason: status === 'failed' ? (payment.err_code ?? payment.status) : null,
    // LiqPay sends no event ID; this triple identifies one update (ADR 0019). A refund still
    // waiting for income is another one than its confirmation, and one part returned than the
    // next, even with the same date.
    dedupKey: `${String(payment.payment_id ?? payment.order_id)}:${payment.status}:${String(payment.end_date ?? payment.create_date)}${fromFutureIncome ? ':waiting' : ''}${partlyReversed ? `:partly:${JSON.stringify(payment.refund_amount)}` : ''}`,
    payload: Object.fromEntries(Object.entries(payment).filter(([key]) => STORED_FIELDS.has(key))),
  };
}

/** `data` decoded: base64 of JSON. Undefined for anything else. */
export function decodeLiqpayData(data: string): unknown {
  try {
    return JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * A verified callback as an update. A verified `data` that does not parse is still recorded,
 * as `ignored` with no payment, and answered 200: LiqPay retrying would not fix it (ADR 0019).
 */
export function liqpayCallbackUpdate(data: string): ProviderUpdate {
  const parsed = liqpayPaymentSchema.safeParse(decodeLiqpayData(data));
  const update = parsed.success ? liqpayUpdate(parsed.data) : undefined;
  if (update !== undefined) return update;
  return {
    provider: 'liqpay',
    providerRef: '',
    status: 'ignored',
    modifiedAt: new Date(),
    amount: 0,
    currency: 'UAH',
    failureReason: null,
    // One record per distinct unreadable body, so a retry of it is still a repeat.
    dedupKey: `unreadable:${createHash('sha256').update(data).digest('hex')}`,
    payload: { unreadable: true },
  };
}
