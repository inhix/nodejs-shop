import type { Measure } from '@shop/contracts';

/**
 * A fiscal cash register (ПРРО), provider-neutral (CLAUDE.md): business code depends on this,
 * never on Checkbox. One implementation today, `CheckboxProvider` (ADR 0021).
 */
export interface FiscalProvider {
  /** The register: test or real, offline or online. */
  registerInfo(): Promise<RegisterInfo>;
  /** Makes sure a shift is open, opening one and waiting for it if needed. */
  ensureShiftOpen(): Promise<void>;
  /**
   * Creates a receipt with our ID. `exists` when that ID was already created (a retry after a
   * lost answer): never a second receipt.
   */
  createReceipt(receipt: FiscalReceiptRequest): Promise<'created' | 'exists'>;
  /**
   * Waits briefly for the receipt to be fiscalized; `pending` if it is still being created,
   * `not_found` if the register has no receipt with this ID.
   */
  receiptOutcome(receiptId: string): Promise<ReceiptOutcome>;
  /**
   * Closes the open shift, the register building the Z-report, and waits for it to close.
   * `no_shift` when none is open. Throws (retryable) when the register is not ready yet.
   */
  closeShift(): Promise<'closed' | 'no_shift'>;
  /**
   * COD (#303): a draft receipt registered under a Nova Poshta waybill (payment control), which
   * the provider fiscalizes itself when the customer collects the parcel. Returns the draft's ID.
   * The provider takes no ID of ours, so call `findCodDraft` first: never two drafts per waybill.
   */
  createCodDraft(receipt: FiscalReceiptRequest, waybillNumber: string): Promise<string>;
  /** The draft registered under this waybill since `since`, or null. */
  findCodDraft(waybillNumber: string, since: Date): Promise<string | null>;
  codDraft(draftId: string): Promise<CodDraftState>;
  /** Deletes a draft not fiscalized; a draft already gone counts as deleted. */
  deleteCodDraft(draftId: string): Promise<void>;
}

/** Where a COD draft stands at the provider. */
export type CodDraftState =
  /** Waiting for the parcel to be collected. */
  | { readonly status: 'waiting' }
  /** Collected and fiscalized: the receipt's ID at the provider. */
  | { readonly status: 'fiscalized'; readonly receiptId: string }
  /** The receipt failed (`receipt_error`), or the customer refused the parcel (`cancelled`). */
  | { readonly status: 'failed'; readonly reason: string };

export interface RegisterInfo {
  readonly isTest: boolean;
  readonly offline: boolean;
}

export interface FiscalReceiptLine {
  /** The SKU. */
  readonly code: string;
  readonly name: string;
  /** Kopiykas per unit: a piece, or 10 cm of fabric. */
  readonly unitPrice: number;
  /** Whole units; the provider's own encoding (Checkbox: thousandths) is the client's job. */
  readonly quantity: number;
  /**
   * `length`: fabric counted in 10 cm steps, which a provider may state in metres (ADR 0032). A
   * piece when left out.
   */
  readonly measure?: Measure;
}

export interface FiscalReceiptRequest {
  /** Our `fiscal_receipts.id`. */
  readonly id: string;
  readonly kind: 'sale' | 'return';
  readonly lines: readonly FiscalReceiptLine[];
  /** Kopiykas off the whole receipt (the order discount). */
  readonly discount: number;
  /**
   * Kopiykas paid: by card, or on a COD draft collected by Nova Poshta. Must equal the lines minus
   * the discount.
   */
  readonly cardPayment: number;
  /** A return whose money staff sent from the shop's bank account, not back through the acquirer. */
  readonly byBankTransfer?: boolean;
  /** Tax rate codes for every line and the discount; empty when the goods are not taxable. */
  readonly taxCodes: readonly number[];
  /** Where the provider emails the receipt; null for none. */
  readonly email: string | null;
  /** On a return: the sale receipt's ID. */
  readonly relatedReceiptId: string | null;
}

export type ReceiptOutcome =
  | {
      readonly status: 'done';
      readonly fiscalCode: string;
      readonly taxUrl: string | null;
      readonly issuedAt: Date;
    }
  | { readonly status: 'pending' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed'; readonly reason: string };

/** The `code` of a `FiscalProviderError` when the register did not answer at all. */
export const NO_ANSWER = 'no_answer';

/** The register refused, failed or did not answer. */
export class FiscalProviderError extends Error {
  /**
   * True, the default, when trying again later may work. False only for a refusal of the receipt
   * (or the draft) itself, which no retry changes: a receipt must not be lost to anything else
   * (#472 T2).
   */
  readonly retryable: boolean;
  /** The provider's error code, e.g. `cash_register.receipts_limit`. */
  readonly code: string | null;
  /** The register, the cashier or access is the trouble: staff could not issue it by hand either. */
  readonly aboutRegister: boolean;

  constructor(
    message: string,
    options?: {
      cause?: unknown;
      retryable?: boolean;
      code?: string | null;
      aboutRegister?: boolean;
    },
  ) {
    super(message, options);
    this.name = 'FiscalProviderError';
    this.retryable = options?.retryable ?? true;
    this.code = options?.code ?? null;
    this.aboutRegister = options?.aboutRegister ?? false;
  }
}

/** Injection token: the register, or undefined when none is configured (development, tests). */
export const FISCAL_PROVIDER = Symbol('FISCAL_PROVIDER');
