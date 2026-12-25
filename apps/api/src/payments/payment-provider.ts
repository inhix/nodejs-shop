import type { CardPaymentProvider, Locale, PaymentAction, PaymentStatus } from '@shop/contracts';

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

export interface RefundablePayment {
  /** monobank `invoiceId`; LiqPay: our payment ID (its `order_id`). */
  readonly providerRef: string;
  /** Kopiykas: the whole payment. */
  readonly amount: number;
}

export interface RefundResult {
  /** `processing`: accepted, not confirmed yet (a `reversed` update confirms it). */
  readonly status: 'succeeded' | 'processing' | 'failed';
  readonly modifiedAt: Date | null;
  /** The provider's code for a failure. */
  readonly failureReason: string | null;
  /**
   * With `processing`: LiqPay took the refund, but pays it out of later payments to the shop, and
   * the customer has the money only then (ADR 0022, #472 T6).
   */
  readonly fromFutureIncome?: boolean;
}

/** One successful payment as the provider's statement shows it (#297). */
export interface SettledPayment {
  /** Our payment ID (monobank `reference`, LiqPay `order_id`). */
  readonly paymentId: string;
  /** Kopiykas taken; null when the provider's sum cannot be read. */
  readonly amount: number | null;
  /** When the provider took the money; null when it cannot be read. */
  readonly at: Date | null;
  /** Refunded since: such a payment no longer counts as money received. */
  readonly refunded: boolean;
}

export interface CreatedPayment {
  /** The provider's ID for it (monobank `invoiceId`), if it has one at this point. */
  readonly providerRef: string | null;
  readonly action: PaymentAction;
}

/**
 * A card payment provider (ADR 0019). Business code depends on this, never on a client. It
 * grows with the PRs that use it (#169, decision 2): webhooks since 3k, status checks in 3l,
 * refunds in Phase 4.
 */
export interface PaymentProvider {
  readonly name: CardPaymentProvider;
  /** Creates the payment page. Throws `PaymentProviderError` when the provider fails. */
  createPayment(payment: NewPayment): Promise<CreatedPayment>;
  /** Stops an unpaid payment from being paid; best effort, the page also expires on its own. */
  cancelUnpaid(providerRef: string): Promise<void>;
  /**
   * Whether a webhook really comes from the provider: its signature checked over the exact
   * signed bytes received (CLAUDE.md, ADR 0019): monobank's raw body, LiqPay's `data` field.
   * Never throws for a bad signature: answers false.
   */
  verifyWebhook(signed: Buffer, signature: string | undefined): Promise<boolean>;
  /**
   * The payment's current status at the provider, as a webhook would report it: used by the
   * reconciliation job (ADR 0019). Null when there is nothing to report yet (LiqPay knows no
   * payment until the customer opens its page). Throws `PaymentProviderError` when the
   * provider fails.
   */
  fetchStatus(attempt: StatusQuery): Promise<ProviderUpdate | null>;
  /**
   * Returns a succeeded payment in full (ADR 0022, #255): monobank `invoice/cancel` with our
   * refund ID as `extRef`, LiqPay `action: refund`. Throws `PaymentProviderError` (retryable
   * when the provider did not answer).
   */
  refund(payment: RefundablePayment, refundId: string): Promise<RefundResult>;
  /**
   * The provider's successful payments between `from` and `to`, for the daily payout check
   * (#297): monobank's statement, LiqPay's payment archive. Only what the check needs is read;
   * payers' names, card masks and IPs never leave the client. Throws `PaymentProviderError`.
   */
  settledPayments(from: Date, to: Date): Promise<SettledPayment[]>;
  /** Loads what verifying needs (e.g. a public key) when the API starts; failures only log. */
  warmUp?(): Promise<void>;
}

/** What `fetchStatus` needs to know about the attempt. */
export interface StatusQuery {
  readonly providerRef: string;
  /** When the attempt's payment page closes; LiqPay reports no expiry of its own (ADR 0019). */
  readonly expiresAt: Date | null;
}

/** One refund request as the provider reports it. */
export interface RefundRequestState {
  /** Our refund ID (monobank `extRef`); null when it was asked for elsewhere (the cabinet). */
  readonly refundId: string | null;
  readonly status: 'processing' | 'succeeded' | 'failed';
}

/**
 * One status update from a provider, provider-neutral (ADR 0019): what a webhook, or later the
 * reconciliation job, reports about a payment. Applied by `PaymentsService.applyUpdate`.
 */
export interface ProviderUpdate {
  readonly provider: CardPaymentProvider;
  /** The provider's ID for the payment (monobank `invoiceId`). */
  readonly providerRef: string;
  /**
   * Our status, or what to do instead: `ignored` for a status we do not act on (`created`,
   * `hold`), `reversed` for money returned: our own refund, or one made outside the shop.
   */
  readonly status: PaymentStatus | 'ignored' | 'reversed';
  /** The provider's modification time: the newer update wins (stale check). */
  readonly modifiedAt: Date;
  /** Kopiykas. */
  readonly amount: number;
  /** ISO 4217 letters, mapped from the provider's own code. */
  readonly currency: string;
  /** The provider's error code for a failure, if any. */
  readonly failureReason: string | null;
  /** Unique per provider for this exact update (monobank sends no event ID). */
  readonly dedupKey: string;
  /**
   * The refund requests the provider lists for the payment, oldest first (monobank `cancelList`).
   * While one runs the payment itself still reads `succeeded` (#484 X1). LiqPay lists none.
   */
  readonly refundRequests?: readonly RefundRequestState[];
  /**
   * The provider says that only a part went back, or a part we cannot read: staff are told (#472
   * T13). Only a full refund counts as one (ADR 0022, #472 T8), so a `reversed` is then `ignored`;
   * a `success` keeps its status.
   */
  readonly partlyReversed?: boolean;
  /** With `reversed`: the update itself says the money is still to come from later payments. */
  readonly fromFutureIncome?: boolean;
  /** The verified body without card or wallet details, to keep in `payment_events`. */
  readonly payload: Readonly<Record<string, unknown>>;
}

/** The provider failed or did not answer; nothing was charged. */
export class PaymentProviderError extends Error {
  /**
   * True when the provider gave no clear answer (a network error, a timeout, 5xx, 429, a body we
   * cannot read), so the same call may work later and nothing may be concluded from it (#484 X1);
   * false when it answered and refused (#228, Q3). A queued job retries only the first kind.
   */
  readonly retryable: boolean;

  constructor(
    readonly provider: CardPaymentProvider,
    message: string,
    options?: { cause?: unknown; retryable?: boolean },
  ) {
    super(message, options);
    this.name = 'PaymentProviderError';
    this.retryable = options?.retryable ?? false;
  }
}

/**
 * Injection token: a client for every provider with credentials, by name. Webhooks and
 * reconciliation use any of them, so attempts under way finish after a provider is no longer
 * offered (ADR 0019, "Configuration"; #181 G4).
 */
export const PAYMENT_PROVIDERS = Symbol('PAYMENT_PROVIDERS');

export type PaymentProviders = ReadonlyMap<CardPaymentProvider, PaymentProvider>;

/** Injection token: the providers offered for new attempts (`CARD_PAYMENT_PROVIDERS`). */
export const OFFERED_PROVIDERS = Symbol('OFFERED_PROVIDERS');

export type OfferedProviders = ReadonlySet<CardPaymentProvider>;
