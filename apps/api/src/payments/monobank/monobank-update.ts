import { createHash } from 'node:crypto';

import { monobankWebhookSchema } from '@shop/contracts';
import type { MonobankWebhook } from '@shop/contracts';

import type { ProviderUpdate } from '../payment-provider.js';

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

/** Fields with card or wallet details: never stored (CLAUDE.md, ADR 0019). */
const PRIVATE_FIELDS = new Set(['paymentInfo', 'walletData', 'tipsInfo']);

/** A verified monobank webhook, or an `invoice/status` answer, as a provider-neutral update. */
export function monobankUpdate(body: MonobankWebhook): ProviderUpdate {
  return {
    provider: 'monobank',
    providerRef: body.invoiceId,
    // A status monobank adds later is recorded, never acted on.
    status: STATUS[body.status] ?? 'ignored',
    modifiedAt: new Date(body.modifiedDate),
    amount: body.amount,
    // #113: monobank sends ISO 4217 numeric codes; anything but hryvnia will not match.
    currency: body.ccy === MONOBANK_UAH ? 'UAH' : `ISO${String(body.ccy)}`,
    failureReason:
      body.status === 'failure' ? (body.errCode ?? body.failureReason ?? 'failure') : null,
    // monobank sends no event ID; this triple identifies one update (ADR 0019).
    dedupKey: `${body.invoiceId}:${body.status}:${body.modifiedDate}`,
    payload: Object.fromEntries(Object.entries(body).filter(([key]) => !PRIVATE_FIELDS.has(key))),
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
