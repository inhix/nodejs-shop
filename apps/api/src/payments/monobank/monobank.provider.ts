import { createVerify } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { monobankWebhookSchema } from '@shop/contracts';
import { z } from 'zod';

import type {
  CreatedPayment,
  NewPayment,
  PaymentProvider,
  ProviderUpdate,
  RefundablePayment,
  RefundResult,
  SettledPayment,
  StatusQuery,
} from '../payment-provider.js';
import { PaymentProviderError } from '../payment-provider.js';
import { MONOBANK_UAH, monobankUpdate } from './monobank-update.js';

/**
 * Our own monobank acquiring client (CLAUDE.md: no third-party payment SDKs), written from
 * docs/vendor/monobank/acquiring.md. Amounts are kopiykas, as monobank takes them; the
 * currency is ISO 4217 numeric (`980` for hryvnia).
 */

/** A provider call the customer waits for; past this it counts as failed (ADR 0019). */
const TIMEOUT_MS = 10_000;

const createdInvoiceSchema = z.object({ invoiceId: z.string().min(1), pageUrl: z.url() });

/** `GET /api/merchant/pubkey`: base64 of a PEM `PUBLIC KEY` (X.509 SubjectPublicKeyInfo). */
const publicKeySchema = z.object({ key: z.string().min(1) });

/** A key fetch inside a webhook must be quick: the provider is waiting (ADR 0019). */
const KEY_TIMEOUT_MS = 2_000;

/** After a failed check the key is fetched again at most this often (monobank's docs). */
const KEY_REFRESH_INTERVAL_MS = 60_000;

/** `invoice/cancel` (docs/vendor/monobank/acquiring.md, "Refund"). */
const cancelSchema = z.object({
  status: z.enum(['processing', 'success', 'failure']),
  modifiedDate: z.iso.datetime({ offset: true }).optional(),
});

/** `statement`: only the fields the payout check reads (#297). */
const statementSchema = z.object({
  list: z.array(
    z.looseObject({
      reference: z.string().optional(),
      status: z.string(),
      amount: z.int().min(0),
      date: z.iso.datetime({ offset: true }),
      // Documented for `invoice/status` only; an entry without these fields counts as a full refund.
      cancelList: z
        .array(
          z.looseObject({
            status: z.string().optional().catch(undefined),
            amount: z.int().min(0).optional().catch(undefined),
          }),
        )
        .optional(),
    }),
  ),
});

/** monobank's error body; `errText` is informational only, per its docs. */
const errorSchema = z.object({ errCode: z.string(), errText: z.string().optional() });

export interface MonobankOptions {
  readonly baseUrl: string;
  /** Merchant or test token. Sent as `X-Token`, never logged. */
  readonly token: string;
}

export class MonobankProvider implements PaymentProvider {
  readonly name = 'monobank' as const;

  private readonly logger = new Logger(MonobankProvider.name);
  /** The webhook public key, PEM; undefined until first fetched. */
  private publicKey: string | undefined;
  /** When a failed check last fetched the key again (the once-a-minute limit). */
  private lastRetryFetch = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: MonobankOptions) {}

  /** Fetches the webhook key at startup, so the first webhook needs no call out. */
  async warmUp(): Promise<void> {
    await this.refreshKey();
  }

  /**
   * docs/vendor/monobank/acquiring.md, "Signature": SHA-256 over the raw body, ECDSA (ASN.1)
   * signature in base64, checked against the cached key. On a failed check the key is fetched
   * again (at most once a minute) and the check repeated once: monobank may have rotated it.
   */
  async verifyWebhook(rawBody: Buffer, signature: string | undefined): Promise<boolean> {
    if (signature === undefined || signature === '') return false;
    if (this.publicKey !== undefined && verify(rawBody, signature, this.publicKey)) return true;
    // No key yet, or monobank rotated it. Only these fetches are limited, not the startup one:
    // a rotation right after a deploy must still get through.
    if (Date.now() - this.lastRetryFetch < KEY_REFRESH_INTERVAL_MS) return false;
    this.lastRetryFetch = Date.now();
    await this.refreshKey().catch(() => undefined);
    return this.publicKey !== undefined && verify(rawBody, signature, this.publicKey);
  }

  private async refreshKey(): Promise<void> {
    try {
      const response = await fetch(`${this.options.baseUrl}/api/merchant/pubkey`, {
        headers: { 'x-token': this.options.token },
        // A redirect would take our key along to wherever it points (#605).
        redirect: 'error',
        signal: AbortSignal.timeout(KEY_TIMEOUT_MS),
      });
      const body = publicKeySchema.safeParse(response.ok ? await response.json() : undefined);
      if (!body.success) throw new Error(`HTTP ${String(response.status)}`);
      this.publicKey = Buffer.from(body.data.key, 'base64').toString('utf8');
    } catch (error) {
      this.logger.warn({ err: error }, "Could not fetch monobank's webhook public key");
      throw error;
    }
  }

  async createPayment(payment: NewPayment): Promise<CreatedPayment> {
    const validity = Math.floor((payment.expiresAt.getTime() - Date.now()) / 1_000);
    if (validity <= 0) throw new Error('A payment must expire in the future');
    const body = await this.post('/api/merchant/invoice/create', {
      amount: payment.amount,
      ccy: MONOBANK_UAH,
      merchantPaymInfo: {
        reference: payment.paymentId,
        destination: `Замовлення №${String(payment.orderNumber)}`,
      },
      redirectUrl: payment.returnUrl,
      webHookUrl: payment.webhookUrl,
      validity,
      // #149, decision 7: charge at once; no hold to finalize.
      paymentType: 'debit',
    });
    const invoice = createdInvoiceSchema.safeParse(body);
    if (!invoice.success) {
      throw new PaymentProviderError('monobank', 'monobank answered without an invoice');
    }
    return {
      providerRef: invoice.data.invoiceId,
      action: { kind: 'redirect', url: invoice.data.pageUrl },
    };
  }

  async cancelUnpaid(invoiceId: string): Promise<void> {
    await this.post('/api/merchant/invoice/remove', { invoiceId });
  }

  /**
   * `GET invoice/status` (docs/vendor/monobank/acquiring.md): the same shape as the webhook, so
   * the reconciliation job feeds it into the webhook's path with the same dedup key (ADR 0019).
   */
  async fetchStatus({ providerRef: invoiceId }: StatusQuery): Promise<ProviderUpdate> {
    const path = `/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`;
    const body = monobankWebhookSchema.safeParse(await this.request('GET', path));
    if (!body.success || body.data.invoiceId !== invoiceId) {
      throw new PaymentProviderError('monobank', 'monobank answered invoice/status with nonsense', {
        retryable: true,
      });
    }
    return monobankUpdate(body.data);
  }

  /**
   * `invoice/cancel` for the whole payment: no `amount` (that is for partial refunds), our
   * refund ID as `extRef`. `success` is final; `processing` waits for the `reversed` update.
   */
  async refund(payment: RefundablePayment, refundId: string): Promise<RefundResult> {
    const body = cancelSchema.safeParse(
      await this.post('/api/merchant/invoice/cancel', {
        invoiceId: payment.providerRef,
        extRef: refundId,
      }),
    );
    if (!body.success) {
      throw new PaymentProviderError('monobank', 'monobank answered invoice/cancel with nonsense', {
        retryable: true,
      });
    }
    const modifiedAt =
      body.data.modifiedDate === undefined ? null : new Date(body.data.modifiedDate);
    const status =
      body.data.status === 'success'
        ? 'succeeded'
        : body.data.status === 'failure'
          ? 'failed'
          : 'processing';
    return { status, modifiedAt, failureReason: status === 'failed' ? 'failure' : null };
  }

  /**
   * `GET /api/merchant/statement` (docs/vendor/monobank/acquiring.md, "Statement"): payments by
   * `date`. The refunds in a `success`'s `cancelList` that did not fail are taken off its amount:
   * nothing left is a full refund, a rest is reported as the amount we have (#423 M14). Card data is
   * never read.
   */
  async settledPayments(from: Date, to: Date): Promise<SettledPayment[]> {
    const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000));
    const body = statementSchema.safeParse(
      await this.request('GET', `/api/merchant/statement?from=${seconds(from)}&to=${seconds(to)}`),
    );
    if (!body.success) {
      throw new PaymentProviderError('monobank', 'monobank answered statement with nonsense', {
        retryable: true,
      });
    }
    return body.data.list
      .filter((item) => item.status === 'success' && item.reference !== undefined)
      .map((item) => {
        const returned = (item.cancelList ?? [])
          .filter((refund) => refund.status !== 'failure')
          .reduce((sum, refund) => sum + (refund.amount ?? item.amount), 0);
        const refunded = returned > 0 && returned >= item.amount;
        return {
          paymentId: item.reference ?? '',
          amount: refunded ? item.amount : item.amount - returned,
          at: new Date(item.date),
          refunded,
        };
      });
  }

  private post(path: string, payload: unknown): Promise<unknown> {
    return this.request('POST', path, payload);
  }

  /** Returns the parsed body, or throws `PaymentProviderError` on any failure. */
  private async request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers: {
          'x-token': this.options.token,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        // A redirect would take our key along to wherever it points (#605).
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new PaymentProviderError(
        'monobank',
        `monobank did not answer ${path.split('?')[0] ?? path}`,
        { cause: error, retryable: true },
      );
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      // The answer was cut off (the timeout, a dropped connection): as good as none.
      throw new PaymentProviderError(
        'monobank',
        `monobank did not finish answering ${path.split('?')[0] ?? path}`,
        { cause: error, retryable: true },
      );
    }
    if (!response.ok) {
      // Only monobank's error code: the body could echo what we sent.
      const code = errorSchema.safeParse(safeJson(text)).data?.errCode ?? 'unknown';
      throw new PaymentProviderError(
        'monobank',
        `monobank refused ${path.split('?')[0] ?? path}: HTTP ${String(response.status)}, ${code}`,
        // Overloaded or failing: the same call may work later. A 4xx is a refusal.
        { retryable: response.status >= 500 || response.status === 429 },
      );
    }
    // `invoice/remove` answers with an empty body.
    return text === '' ? undefined : safeJson(text);
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** ECDSA check of `signature` (base64) over `body`; false for anything malformed. */
function verify(body: Buffer, signature: string, publicKeyPem: string): boolean {
  try {
    const verifier = createVerify('SHA256');
    verifier.update(body);
    verifier.end();
    return verifier.verify(publicKeyPem, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
