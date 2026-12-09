import type { CardPaymentProvider, Locale, PaymentAction } from '@shop/contracts';

/** What a provider needs to open a payment page for one attempt. */
export interface NewPayment {
  /** Our payment ID: monobank `reference`, LiqPay `order_id`. Unique per attempt (ADR 0019). */
  readonly paymentId: string;
  /** Shown to the customer on the provider's page, e.g. "Замовлення №100123". */
  readonly orderNumber: number;
  /** Kopiykas. */
  readonly amount: number;
  /** The page stops accepting payment at this time. */
  readonly expiresAt: Date;
  /** Where the customer's browser returns, success or not. Never trusted (CLAUDE.md). */
  readonly returnUrl: string;
  /** Where the provider posts status changes. */
  readonly webhookUrl: string;
  readonly locale: Locale;
}

export interface CreatedPayment {
  /** The provider's ID for it (monobank `invoiceId`), if it has one at this point. */
  readonly providerRef: string | null;
  readonly action: PaymentAction;
}

/**
 * A card payment provider (ADR 0019). Business code depends on this, never on a client. It
 * grows with the PRs that use it (#169, decision 2): webhooks in 3k, status checks in 3l,
 * refunds in Phase 4.
 */
export interface PaymentProvider {
  readonly name: CardPaymentProvider;
  /** Creates the payment page. Throws `PaymentProviderError` when the provider fails. */
  createPayment(payment: NewPayment): Promise<CreatedPayment>;
  /** Stops an unpaid payment from being paid; best effort, the page also expires on its own. */
  cancelUnpaid(providerRef: string): Promise<void>;
}

/** The provider failed or did not answer; nothing was charged. */
export class PaymentProviderError extends Error {
  constructor(
    readonly provider: CardPaymentProvider,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PaymentProviderError';
  }
}

/** Injection token: the enabled providers, by name. */
export const PAYMENT_PROVIDERS = Symbol('PAYMENT_PROVIDERS');

export type PaymentProviders = ReadonlyMap<CardPaymentProvider, PaymentProvider>;
