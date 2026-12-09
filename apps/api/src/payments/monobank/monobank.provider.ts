import { z } from 'zod';

import type { CreatedPayment, NewPayment, PaymentProvider } from '../payment-provider.js';
import { PaymentProviderError } from '../payment-provider.js';

/**
 * Our own monobank acquiring client (CLAUDE.md: no third-party payment SDKs), written from
 * docs/vendor/monobank/acquiring.md. Amounts are kopiykas, as monobank takes them; the
 * currency is ISO 4217 numeric (`980` for hryvnia).
 */

/** ISO 4217 numeric code for UAH (#113). */
export const MONOBANK_UAH = 980;

/** A provider call the customer waits for; past this it counts as failed (ADR 0019). */
const TIMEOUT_MS = 10_000;

const createdInvoiceSchema = z.object({ invoiceId: z.string().min(1), pageUrl: z.url() });

/** monobank's error body; `errText` is informational only, per its docs. */
const errorSchema = z.object({ errCode: z.string(), errText: z.string().optional() });

export interface MonobankOptions {
  readonly baseUrl: string;
  /** Merchant or test token. Sent as `X-Token`, never logged. */
  readonly token: string;
}

export class MonobankProvider implements PaymentProvider {
  readonly name = 'monobank' as const;

  constructor(private readonly options: MonobankOptions) {}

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

  /** POSTs JSON; returns the parsed body, or throws `PaymentProviderError` on any failure. */
  private async post(path: string, payload: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-token': this.options.token },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new PaymentProviderError('monobank', `monobank did not answer ${path}`, {
        cause: error,
      });
    }
    const text = await response.text();
    if (!response.ok) {
      // Only monobank's error code: the body could echo what we sent.
      const code = errorSchema.safeParse(safeJson(text)).data?.errCode ?? 'unknown';
      throw new PaymentProviderError(
        'monobank',
        `monobank refused ${path}: HTTP ${String(response.status)}, ${code}`,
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
