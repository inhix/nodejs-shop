import { createHash } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { monobankWebhookSchema } from '@shop/contracts';
import type { MonobankWebhook } from '@shop/contracts';
import { z } from 'zod';

import type { ProviderUpdate, RefundRequestState } from '../payment-provider.js';

/** ISO 4217 numeric code for UAH (#113). */
export const MONOBANK_UAH = 980;

/** monobank's invoice statuses (docs/vendor/monobank/acquiring.md) → ours (ADR 0019). */
const STATUS: Readonly<Record<string, ProviderUpdate['status']>> = {
  processing: 'processing',
  success: 'succeeded',
  failure: 'failed',
  expired: 'expired',
  reversed: 'reversed',
  // The invoice exists, or the amount is only held: nothing for us to act on.
  created: 'ignored',
  hold: 'ignored',
};

/**
 * The fields kept in `payment_events` (docs/vendor/monobank/acquiring.md, "invoice/status"). A
 * list of what to keep, as for LiqPay: `paymentInfo`, `walletData`, `tipsInfo` and anything
 * monobank adds later stay out (CLAUDE.md, ADR 0019, #198 L11).
 */
const STORED_FIELDS = new Set([
  'invoiceId',
  'status',
  'failureReason',
  'errCode',
  'amount',
  'ccy',
  'finalAmount',
  'createdDate',
  'modifiedDate',
  'reference',
  'destination',
]);

/** `cancelList` (docs/vendor/monobank/acquiring.md): the refund requests of an invoice. */
const cancelListSchema = z.array(
  z.looseObject({
    status: z.string(),
    extRef: z.string().nullish(),
    amount: z.int().min(0).optional().catch(undefined),
  }),
);

/** A status monobank adds later is not final as far as we know: `processing`. */
function refundRequests(body: MonobankWebhook): RefundRequestState[] {
  if (body.cancelList === undefined || body.cancelList === null) return [];
  const list = cancelListSchema.safeParse(body.cancelList);
  // There are requests, but we cannot read them: one may be running.
  if (!list.success) return [{ refundId: null, status: 'processing' }];
  return list.data.map(({ status, extRef }) => ({
    refundId: extRef ?? null,
    status: status === 'success' ? 'succeeded' : status === 'failure' ? 'failed' : 'processing',
  }));
}

/**
 * `finalAmount` "changes after payment and refunds": some of the money is still ours. Only an
 * amount in between proves it; what a full refund leaves there is not documented.
 */
const finalAmountSchema = z.object({ finalAmount: z.number() });

function isPartlyReversed(body: MonobankWebhook, returned: number): boolean {
  // Which status a part leaves is not documented: it may stay `success` (#472 T13).
  if (body.status === 'success') return returned > 0 && returned < body.amount;
  const left = finalAmountSchema.safeParse(body).data?.finalAmount;
  return body.status === 'reversed' && left !== undefined && left > 0 && left < body.amount;
}

/** Kopiykas in the refunds that are done. */
function returnedAmount(body: MonobankWebhook): number {
  const list = cancelListSchema.safeParse(body.cancelList).data ?? [];
  return list
    .filter((refund) => refund.status === 'success')
    .reduce((sum, refund) => sum + (refund.amount ?? 0), 0);
}

const logger = new Logger('MonobankUpdate');

/** A verified monobank webhook, or an `invoice/status` answer, as a provider-neutral update. */
export function monobankUpdate(body: MonobankWebhook): ProviderUpdate {
  // Not required by monobank's docs: fall back rather than lose a signed update (#198 L5).
  const changedAt = body.modifiedDate ?? body.createdDate;
  if (body.modifiedDate === undefined) {
    logger.warn({ status: body.status }, 'monobank update without modifiedDate; using a fallback');
  }
  const returned = returnedAmount(body);
  const partlyReversed = isPartlyReversed(body, returned);
  return {
    provider: 'monobank',
    providerRef: body.invoiceId,
    // A status monobank adds later is recorded, never acted on.
    status:
      partlyReversed && body.status === 'reversed' ? 'ignored' : (STATUS[body.status] ?? 'ignored'),
    partlyReversed,
    modifiedAt: changedAt === undefined ? new Date() : new Date(changedAt),
    amount: body.amount,
    // #113: monobank sends ISO 4217 numeric codes; anything but hryvnia will not match.
    currency: body.ccy === MONOBANK_UAH ? 'UAH' : `ISO${String(body.ccy)}`,
    failureReason:
      body.status === 'failure' ? (body.errCode ?? body.failureReason ?? 'failure') : null,
    refundRequests: refundRequests(body),
    // monobank sends no event ID; this triple identifies one update (ADR 0019). Another part
    // returned is another update, even in the same second.
    dedupKey: `${body.invoiceId}:${body.status}:${changedAt ?? 'undated'}${partlyReversed ? `:partly:${String(returned)}` : ''}`,
    payload: Object.fromEntries(Object.entries(body).filter(([key]) => STORED_FIELDS.has(key))),
  };
}

/**
 * A verified webhook body as an update (#181 G8). One that is not a `MonobankWebhook` is still
 * recorded, as `ignored` with no payment, and answered 200: monobank retrying would not fix it
 * (ADR 0019, "Webhooks" step 2). Read only after the signature over `rawBody` checked out.
 */
export function monobankWebhookUpdate(body: unknown, rawBody: Buffer): ProviderUpdate {
  const parsed = monobankWebhookSchema.safeParse(body);
  if (parsed.success) return monobankUpdate(parsed.data);
  return {
    provider: 'monobank',
    providerRef: '',
    status: 'ignored',
    modifiedAt: new Date(),
    amount: 0,
    currency: 'UAH',
    failureReason: null,
    // One record per distinct unreadable body, so a retry of it is still a repeat.
    dedupKey: `unreadable:${createHash('sha256').update(rawBody).digest('hex')}`,
    payload: { unreadable: true },
  };
}
