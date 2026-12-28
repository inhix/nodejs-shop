import { createHash, timingSafeEqual } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { z } from 'zod';

import type {
  CreatedPayment,
  NewPayment,
  PaymentProvider,
  ProviderUpdate,
  StatusQuery,
  RefundablePayment,
  RefundResult,
  SettledPayment,
} from '../payment-provider.js';
import { PaymentProviderError } from '../payment-provider.js';
import {
  decodeLiqpayData,
  LIQPAY_WARNING_STATUSES,
  liqpayDate,
  liqpayDeadline,
  liqpayPaymentSchema,
  liqpayUpdate,
  toHryvnias,
  toKopiykas,
  waitsForIncome,
} from './liqpay-update.js';

/**
 * Our own LiqPay client (CLAUDE.md: no third-party payment SDKs), written from
 * docs/vendor/liqpay/checkout.md (#177). Every message is `data` (base64 of JSON) and
 * `signature`, base64 SHA3-256 over `private_key + data + private_key`. The sandbox refuses
 * SHA-1 on version 7 (checked 2026-12-10), so SHA3-256 is the only scheme accepted.
 */

/** A status check runs in the worker; past this it counts as failed until the next run. */
const TIMEOUT_MS = 10_000;

const API_VERSION = 7;

/** For a payment made in the page's last second, and for clocks that differ. */
const UNOPENED_GRACE_MS = 2 * 60 * 1000;

/** A request the API refused, or a payment it does not know. */
const errorSchema = z.object({ result: z.literal('error'), err_code: z.string().optional() });

/** `action: reports`: only the fields the payout check reads (#297). */
const reportsSchema = z.object({
  result: z.literal('success'),
  data: z.array(
    z.looseObject({
      order_id: z.string(),
      status: z.string(),
      amount: z.union([z.number(), z.string()]),
      create_date: z.union([z.number(), z.string()]),
      end_date: z.union([z.number(), z.string()]).optional(),
    }),
  ),
});

/** `action: refund`'s answer (docs/vendor/liqpay/checkout.md, "Refund"). */
const refundAnswerSchema = z.object({
  result: z.literal('ok'),
  status: z.string(),
  wait_amount: z.unknown().optional(),
});

export interface LiqpayOptions {
  readonly baseUrl: string;
  readonly publicKey: string;
  /** Signs every message. Never logged, never sent anywhere. */
  readonly privateKey: string;
}

/**
 * What the checkout page offers: cards, the wallets that pay by card, and Privat24, PrivatBank's
 * app, which many Ukrainian customers prefer (owner's decision 2026-12-13, amending #181 Q4).
 * Never cash, invoices or instalments, whose statuses we do not model. Left to the shop's
 * cabinet settings, the page would offer whatever is switched on there.
 */
export const LIQPAY_PAYTYPES = 'card,apay,gpay,privat24';

export class LiqpayProvider implements PaymentProvider {
  readonly name = 'liqpay' as const;

  private readonly logger = new Logger(LiqpayProvider.name);

  constructor(private readonly options: LiqpayOptions) {}

  /**
   * No network call: the customer's browser posts the signed form to LiqPay's checkout page
   * (ADR 0019). `order_id` is our payment ID, also kept as `provider_ref` (#177, decision 1).
   */
  createPayment(payment: NewPayment): Promise<CreatedPayment> {
    const fields = this.sign({
      action: 'pay',
      amount: toHryvnias(payment.amount),
      currency: 'UAH',
      description: `Замовлення №${String(payment.orderNumber)}`,
      order_id: payment.paymentId,
      expired_date: liqpayDeadline(payment.expiresAt),
      // Its page has no Russian (docs/vendor/liqpay/checkout.md).
      language: payment.locale === 'en' ? 'en' : 'uk',
      result_url: payment.returnUrl,
      server_url: payment.webhookUrl,
      paytypes: LIQPAY_PAYTYPES,
    });
    return Promise.resolve({
      providerRef: payment.paymentId,
      action: { kind: 'form', action: `${this.options.baseUrl}/api/3/checkout`, fields },
    });
  }

  /** LiqPay has no call to cancel an unpaid checkout; its `expired_date` closes it. */
  cancelUnpaid(): Promise<void> {
    return Promise.resolve();
  }

  /** The signature over `data`, compared in constant time, and `data` for our shop only. */
  verifyWebhook(signed: Buffer, signature: string | undefined): Promise<boolean> {
    if (signature === undefined) return Promise.resolve(false);
    const expected = this.digest(signed.toString('utf8'));
    const received = Buffer.from(signature, 'base64');
    const authentic = received.length === expected.length && timingSafeEqual(received, expected);
    if (!authentic) return Promise.resolve(false);
    const data = decodeLiqpayData(signed.toString('utf8'));
    const publicKey = z.object({ public_key: z.string() }).safeParse(data).data?.public_key;
    return Promise.resolve(publicKey === this.options.publicKey);
  }

  /**
   * `action: status` by our `order_id`. LiqPay knows no payment until the customer opens the
   * page (`payment_not_found`, checked in the sandbox): that is nothing to report until the
   * attempt's own deadline passes, and then it expired unpaid (ADR 0019; #177, decision 3): two
   * minutes later, because reconciliation never asks about an expired attempt again (#484 X2).
   */
  async fetchStatus(attempt: StatusQuery): Promise<ProviderUpdate | null> {
    const body = await this.request({ action: 'status', order_id: attempt.providerRef });
    const refused = errorSchema.safeParse(body);
    if (refused.success && refused.data.err_code === 'payment_not_found') {
      const closedAt = attempt.expiresAt?.getTime();
      if (closedAt === undefined || Date.now() < closedAt + UNOPENED_GRACE_MS) return null;
      return {
        provider: 'liqpay',
        providerRef: attempt.providerRef,
        status: 'expired',
        modifiedAt: new Date(closedAt),
        amount: 0,
        currency: 'UAH',
        failureReason: null,
        dedupKey: `${attempt.providerRef}:expired`,
        payload: {
          order_id: attempt.providerRef,
          status: 'expired',
          err_code: 'payment_not_found',
        },
      };
    }
    const payment = liqpayPaymentSchema.safeParse(body);
    const update = payment.success ? liqpayUpdate(payment.data) : undefined;
    if (refused.success || update?.providerRef !== attempt.providerRef) {
      throw new PaymentProviderError(
        'liqpay',
        `LiqPay refused or garbled a status check: ${refused.data?.err_code ?? 'unreadable answer'}`,
        { retryable: !refused.success },
      );
    }
    if (payment.success && LIQPAY_WARNING_STATUSES.has(payment.data.status)) {
      this.logger.warn({ status: payment.data.status }, 'LiqPay holds a payment for review');
    }
    return update;
  }

  /**
   * `action: refund` for the whole payment (docs/vendor/liqpay/checkout.md, "Refund"). `reversed`
   * is done, except with `wait_amount: true`: LiqPay then pays it out of future incoming payments,
   * and the customer has the money only once they cover it (#472 T6).
   */
  async refund(payment: RefundablePayment): Promise<RefundResult> {
    const body = await this.request({
      action: 'refund',
      order_id: payment.providerRef,
      amount: toHryvnias(payment.amount),
    });
    const refused = errorSchema.safeParse(body);
    if (refused.success) {
      return {
        status: 'failed',
        modifiedAt: null,
        failureReason: refused.data.err_code ?? 'error',
      };
    }
    const answer = refundAnswerSchema.safeParse(body);
    if (!answer.success) {
      throw new PaymentProviderError('liqpay', 'LiqPay answered a refund with nonsense', {
        retryable: true,
      });
    }
    if (waitsForIncome(answer.data.wait_amount)) {
      this.logger.warn({ orderId: payment.providerRef }, 'LiqPay refund paid from future income');
      return {
        status: 'processing',
        modifiedAt: null,
        failureReason: null,
        fromFutureIncome: true,
      };
    }
    // A refusal inside an `ok` (#472 T14): waiting for it would wait for ever.
    if (['failure', 'error'].includes(answer.data.status)) {
      return { status: 'failed', modifiedAt: null, failureReason: answer.data.status };
    }
    return {
      status: answer.data.status === 'reversed' ? 'succeeded' : 'processing',
      modifiedAt: null,
      failureReason: null,
    };
  }

  /**
   * `action: reports` (docs/vendor/liqpay/checkout.md, "Payment archive"): checked on the
   * sandbox (#297): version 7 with SHA3-256 works and the answer is `{ result: 'success', data }`.
   * `reversed` payments were refunded, and `wait_compensation` ones are paid, as in the webhook
   * path (#423 M4). Payers' names, phones, card masks and IPs in the archive
   * are never read. A payment whose sum or date is unreadable is still listed: left out, money we
   * never recorded would go unnoticed (#423 M14).
   */
  async settledPayments(from: Date, to: Date): Promise<SettledPayment[]> {
    const body = await this.request({
      action: 'reports',
      date_from: String(from.getTime()),
      date_to: String(to.getTime()),
    });
    const refused = errorSchema.safeParse(body);
    if (refused.success) {
      throw new PaymentProviderError(
        'liqpay',
        `LiqPay refused the payment archive: ${refused.data.err_code ?? 'error'}`,
      );
    }
    const archive = reportsSchema.safeParse(body);
    if (!archive.success) {
      throw new PaymentProviderError('liqpay', 'LiqPay answered reports with nonsense', {
        retryable: true,
      });
    }
    return archive.data.data
      .filter((item) => ['success', 'wait_compensation', 'reversed'].includes(item.status))
      .map((item) => ({
        paymentId: item.order_id,
        amount: toKopiykas(item.amount) ?? null,
        at: liqpayDate(item.end_date) ?? liqpayDate(item.create_date) ?? null,
        refunded: item.status === 'reversed',
      }));
  }

  private sign(params: Record<string, string>): { data: string; signature: string } {
    const json = JSON.stringify({
      version: API_VERSION,
      public_key: this.options.publicKey,
      ...params,
    });
    const data = Buffer.from(json).toString('base64');
    return { data, signature: this.digest(data).toString('base64') };
  }

  private digest(data: string): Buffer {
    const key = this.options.privateKey;
    return createHash('sha3-256')
      .update(key + data + key)
      .digest();
  }

  /** A signed server-to-server call; the parsed answer, or `PaymentProviderError`. */
  private async request(params: Record<string, string>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}/api/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(this.sign(params)).toString(),
        // A redirect would take our key along to wherever it points (#605).
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new PaymentProviderError('liqpay', 'LiqPay did not answer', {
        cause: error,
        retryable: true,
      });
    }
    if (!response.ok) {
      throw new PaymentProviderError('liqpay', `LiqPay answered HTTP ${String(response.status)}`, {
        retryable: response.status >= 500 || response.status === 429,
      });
    }
    try {
      return await response.json();
    } catch (error) {
      // Cut off by the timeout, or a maintenance page: it says nothing about the payment.
      throw new PaymentProviderError('liqpay', 'LiqPay answered with no JSON', {
        cause: error,
        retryable: true,
      });
    }
  }
}
