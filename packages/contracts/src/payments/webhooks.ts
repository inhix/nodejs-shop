import { z } from 'zod';

/**
 * Provider webhooks (ADR 0019, #171). Only the provider calls them; each is trusted only once
 * its signature checks out over the exact bytes received.
 */

/** monobank's signature header: base64 ECDSA over the raw body (docs/vendor/monobank). */
export const MONOBANK_SIGNATURE_HEADER = 'x-sign';

/**
 * monobank's invoice update, as `invoice/status` returns it (docs/vendor/monobank). Lenient on
 * purpose: only what we act on is required, and other fields (or a status we do not know yet)
 * pass through, so a genuine update is recorded rather than bounced.
 */
export const monobankWebhookSchema = z
  .looseObject({
    invoiceId: z.string().min(1).max(100),
    status: z.string().min(1).max(40),
    /** Kopiykas. */
    amount: z.int().min(0),
    /** ISO 4217 numeric; 980 is hryvnia. */
    ccy: z.int(),
    /**
     * The update with the larger `modifiedDate` is the current one. Not marked required in
     * monobank's docs (#198 L5): without it we fall back to `createdDate`, then the time received.
     */
    modifiedDate: z.iso.datetime({ offset: true }).optional(),
    createdDate: z.iso.datetime({ offset: true }).optional(),
    failureReason: z.string().optional(),
    errCode: z.string().optional(),
  })
  .meta({ id: 'MonobankWebhook' });

export type MonobankWebhook = z.infer<typeof monobankWebhookSchema>;

/**
 * What the monobank webhook route accepts before the signature is checked: any JSON value
 * (#181 G8, #198 L17). Its shape (`MonobankWebhook`) is checked only once `X-Sign` verifies, so an
 * unsigned body is refused as unsigned, and a signed one we cannot read is still recorded.
 */
export const monobankWebhookBodySchema = z.unknown().meta({
  id: 'MonobankWebhookBody',
  description:
    'monobank’s invoice update (docs/vendor/monobank), read only after `X-Sign` verifies.',
});

/**
 * LiqPay's callback (docs/vendor/liqpay/checkout.md): a form with `data`, base64 of the payment
 * as JSON, and `signature`, base64 SHA3-256 over `private_key + data + private_key`. `data` is
 * decoded only after the signature checks out.
 */
export const liqpayCallbackSchema = z
  .strictObject({
    data: z.string().min(1).max(32_768),
    signature: z.string().min(1).max(128),
  })
  .meta({ id: 'LiqpayCallback' });

export type LiqpayCallback = z.infer<typeof liqpayCallbackSchema>;

/** What a webhook answers once the update is recorded (or recognised as a repeat). */
export const webhookAckSchema = z.object({ received: z.literal(true) }).meta({ id: 'WebhookAck' });

export type WebhookAck = z.infer<typeof webhookAckSchema>;
