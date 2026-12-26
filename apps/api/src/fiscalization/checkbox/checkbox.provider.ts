import { Logger } from '@nestjs/common';
import { pricePerMetre } from '@shop/contracts';
import { z } from 'zod';

import { FiscalProviderError, NO_ANSWER } from '../fiscal-provider.js';
import type {
  CodDraftState,
  FiscalProvider,
  FiscalReceiptLine,
  FiscalReceiptRequest,
  ReceiptOutcome,
  RegisterInfo,
} from '../fiscal-provider.js';
import type { TokenStore } from './token-store.js';

const TIMEOUT_MS = 30_000;
/** Sent on every request, as Checkbox requires (docs/vendor/checkbox/api.md, "Headers"). */
const CLIENT_NAME = 'shop-api';
const CLIENT_VERSION = '1';
/** The payment label for both card providers (accountant, 2026-12-19). */
export const CARD_PAYMENT_LABEL = 'Інтернет еквайринг';
/** Money sent from the shop's bank account: cashless, but not acquiring (#433 R9). */
export const TRANSFER_PAYMENT_LABEL = 'З поточного рахунку';
/** A COD draft's payment: "завжди має значення" (always) `ETTN` / "Експрес-накладна" (#303). */
export const COD_PAYMENT_LABEL = 'Експрес-накладна';
/** Drafts listed per page when looking for one by waybill (the maximum is 1000). */
const DRAFT_PAGE = 500;

export interface CheckboxOptions {
  readonly baseUrl: string;
  /** The register's license key. A credential: never logged. */
  readonly licenseKey: string;
  /** The cashier's PIN. A credential: never logged. */
  readonly cashierPin: string;
  readonly tokens: TokenStore;
  /** Waits between polls of a shift or a receipt; tests shorten them. */
  readonly pollDelaysMs?: readonly number[];
}

/** Polls over about 30 seconds; a receipt still `CREATED` after that is retried by the job. */
const DEFAULT_POLL_DELAYS_MS = [100, 250, 500, 1_000, 2_000, 3_000, 5_000, 8_000, 10_000];

/**
 * Refusals of the receipt itself (vendor doc, "Errors"), like any 422: sent again, it would be
 * refused again. Every other code, the undocumented ones included, may be about the register, the
 * cashier or the shift, so the receipt is kept and sent again later. That is safe with an unknown
 * code too: the repeat carries the same receipt ID, so there is never a second one (#472 T2).
 */
const RECEIPT_REFUSALS: ReadonlySet<string> = new Set([
  'receipt.goods_to_return',
  'receipt.goods_already_returned',
  'receipt.related_not_found',
  'receipt.payment_sum_too_small',
]);

/** Error codes about access, the cashier or the register, not about one receipt or draft. */
const REGISTER_CODES = /^(base|cash_register|cashier|online)\./;

/** Statuses that say so for a COD draft, whatever the code (#472 T2). */
const NOT_ABOUT_THE_DRAFT: readonly number[] = [401, 403, 409, 429];

const errorSchema = z.looseObject({ code: z.string().optional(), message: z.unknown().optional() });
const tokenSchema = z.looseObject({ access_token: z.string().min(1) });
const shiftSchema = z.looseObject({
  id: z.string(),
  status: z.enum(['CREATED', 'OPENING', 'OPENED', 'CLOSING', 'CLOSED']),
});
const registerSchema = z.looseObject({ is_test: z.boolean(), offline_mode: z.boolean() });
const receiptSchema = z.looseObject({
  id: z.string(),
  status: z.enum(['CREATED', 'DONE', 'ERROR', 'CANCELLATION', 'CANCELLED']),
  fiscal_code: z.string().nullish(),
  fiscal_date: z.string().nullish(),
  tax_url: z.string().nullish(),
});

/** The lines of a created receipt, as `GoodItemModel` has them: `sum` per line (vendor doc). */
const createdGoodsSchema = z.looseObject({
  goods: z.array(z.looseObject({ sum: z.int().optional() })).optional(),
});

/**
 * The lines of a created receipt whose `sum` (Checkbox's own arithmetic) differs from ours
 * (unit price × quantity), by SKU. Empty when they agree, or when the answer has no lines.
 */
export function differingLineSums(
  receipt: FiscalReceiptRequest,
  body: unknown,
): { code: string; ours: number; theirs: number }[] {
  const goods = createdGoodsSchema.safeParse(body).data?.goods;
  if (goods === undefined) return [];
  return receipt.lines.flatMap((line, index) => {
    const theirs = goods[index]?.sum;
    const ours = line.unitPrice * line.quantity;
    return theirs === undefined || theirs === ours ? [] : [{ code: line.code, ours, theirs }];
  });
}

/**
 * Checkbox's price is per whole unit ("за quantity = 1000"): a piece, or a metre of fabric, whose
 * price per 10 cm we store (ADR 0032).
 */
function checkboxPrice(line: FiscalReceiptLine): number {
  return line.measure === 'length' ? pricePerMetre(line.unitPrice) : line.unitPrice;
}

/** Thousandths of that unit: 1 piece = 1000; 13 steps of 10 cm = 1.3 m = 1300. */
function checkboxQuantity(line: FiscalReceiptLine): number {
  return line.measure === 'length' ? line.quantity * 100 : line.quantity * 1000;
}

// The wiki shows the statuses in lower case, the OpenAPI document in capitals (vendor doc).
const draftSchema = z.looseObject({
  id: z.string().min(1),
  ettnNumber: z.string().nullish(),
  status: z.string().transform((status) => status.toLowerCase()),
  receiptId: z.string().nullish(),
  rawError: z.string().nullish(),
});

interface Answer {
  readonly status: number;
  /** Undefined when it is not JSON. Never `null`, which means "no open shift" (#472 T17). */
  readonly body: unknown;
}

/**
 * Our own Checkbox client (ADR 0021, docs/vendor/checkbox/api.md): a cashier signed in by PIN,
 * its token cached in the token store and renewed when Checkbox calls it invalid.
 */
export class CheckboxProvider implements FiscalProvider {
  private readonly logger = new Logger(CheckboxProvider.name);
  private readonly delays: readonly number[];

  constructor(private readonly options: CheckboxOptions) {
    this.delays = options.pollDelaysMs ?? DEFAULT_POLL_DELAYS_MS;
  }

  async registerInfo(): Promise<RegisterInfo> {
    const answer = await this.call('GET', '/api/v1/cash-registers/info', undefined, {
      license: true,
    });
    const register = registerSchema.safeParse(this.expectOk(answer, 'register info'));
    if (!register.success) throw new FiscalProviderError('Checkbox register info is unreadable');
    return { isTest: register.data.is_test, offline: register.data.offline_mode };
  }

  async ensureShiftOpen(): Promise<void> {
    // No shift: Checkbox answers 200 with `null` (checked on a test register, #259).
    const shift = await this.currentShift();
    if (shift?.status === 'OPENED') return;
    if (shift === undefined || shift.status === 'CLOSED' || shift.status === 'CLOSING') {
      if (shift?.status === 'CLOSING') {
        throw new FiscalProviderError('The Checkbox shift is closing; try again', {
          retryable: true,
        });
      }
      const opened = await this.call('POST', '/api/v1/shifts', {}, { license: true });
      if (opened.status >= 400 && opened.status < 500) {
        // Refused: most likely another worker opened one meanwhile (no lock while Redis is down).
        const now = await this.call('GET', '/api/v1/cashier/shift');
        const other = shiftSchema.safeParse(now.body).data;
        if (other !== undefined && ['CREATED', 'OPENING', 'OPENED'].includes(other.status)) {
          return other.status === 'OPENED' ? undefined : this.waitForShift(other.id);
        }
      }
      const created = shiftSchema.safeParse(this.expectOk(opened, 'open a shift'));
      if (!created.success) throw new FiscalProviderError('Checkbox opened an unreadable shift');
      this.logger.log({ shiftId: created.data.id }, 'Checkbox shift opening');
      return this.waitForShift(created.data.id);
    }
    // CREATED or OPENING: someone (another worker) is opening it.
    return this.waitForShift(shift.id);
  }

  async createReceipt(receipt: FiscalReceiptRequest): Promise<'created' | 'exists'> {
    const answer = await this.call('POST', '/api/v1/receipts/sell', sellPayload(receipt));
    if (answer.status === 201 || answer.status === 200) {
      this.checkLineSums(receipt, answer.body);
      return 'created';
    }
    const error = errorSchema.safeParse(answer.body).data;
    if (answer.status === 400 && error?.code === 'receipt.already_exists') return 'exists';
    throw this.failure(answer, 'create a receipt', { final: refusesReceipt(answer) });
  }

  async receiptOutcome(receiptId: string): Promise<ReceiptOutcome> {
    for (const delay of [0, ...this.delays]) {
      if (delay > 0) await sleep(delay);
      const answer = await this.call('GET', `/api/v1/receipts/${encodeURIComponent(receiptId)}`);
      // 429: "the receipt is being created, retry later".
      if (answer.status === 429) continue;
      if (answer.status === 404) return { status: 'not_found' };
      const receipt = receiptSchema.safeParse(this.expectOk(answer, 'read a receipt'));
      if (!receipt.success) throw new FiscalProviderError('Checkbox receipt is unreadable');
      const { status, fiscal_code: fiscalCode } = receipt.data;
      if (status === 'DONE' && fiscalCode) {
        return {
          status: 'done',
          fiscalCode,
          taxUrl: receipt.data.tax_url ?? null,
          issuedAt: new Date(receipt.data.fiscal_date ?? Date.now()),
        };
      }
      if (status === 'ERROR' || status === 'CANCELLED' || status === 'CANCELLATION') {
        return { status: 'failed', reason: status };
      }
    }
    return { status: 'pending' };
  }

  async closeShift(): Promise<'closed' | 'no_shift'> {
    const current = await this.currentShift();
    if (current === undefined || current.status === 'CLOSED') return 'no_shift';
    if (current.status === 'OPENED') {
      // No body: Checkbox builds the Z-report itself (recommended by its docs).
      const answer = await this.call('POST', '/api/v1/shifts/close');
      if (answer.status < 200 || answer.status >= 300) {
        // E.g. `cash_register.is_not_ready` while a transaction is unfinished: try again later.
        const failure = this.failure(answer, 'close the shift');
        throw new FiscalProviderError(failure.message, { retryable: true, code: failure.code });
      }
      this.logger.log({ shiftId: current.id }, 'Checkbox shift closing');
    } else if (current.status !== 'CLOSING') {
      // Still opening: nothing can be closed yet.
      throw new FiscalProviderError('The Checkbox shift is still opening', { retryable: true });
    }
    for (const delay of this.delays) {
      await sleep(delay);
      const answer = await this.call('GET', `/api/v1/shifts/${encodeURIComponent(current.id)}`);
      if (shiftSchema.safeParse(this.expectOk(answer, 'read a shift')).data?.status === 'CLOSED') {
        this.logger.log({ shiftId: current.id }, 'Checkbox shift closed');
        return 'closed';
      }
    }
    throw new FiscalProviderError('The Checkbox shift is not closed yet', { retryable: true });
  }

  async createCodDraft(receipt: FiscalReceiptRequest, waybillNumber: string): Promise<string> {
    const answer = await this.call(
      'POST',
      '/api/v1/ettn',
      codDraftPayload(receipt, waybillNumber),
      {
        license: true,
      },
    );
    const draft = draftSchema.safeParse(
      this.expectOk(answer, 'register a COD draft', { final: refusesDraft(answer) }),
    );
    if (!draft.success) throw new FiscalProviderError('Checkbox COD draft is unreadable');
    return draft.data.id;
  }

  async findCodDraft(waybillNumber: string, since: Date): Promise<string | null> {
    // A day earlier: the docs do not say which time zone `date_from` is in.
    const from = new Date(since.getTime() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
    for (let offset = 0; ; offset += DRAFT_PAGE) {
      const query = new URLSearchParams({
        date_from: from,
        provider: 'novapost',
        limit: String(DRAFT_PAGE),
        offset: String(offset),
      });
      const answer = await this.call('GET', `/api/v1/ettn?${query.toString()}`, undefined, {
        license: true,
      });
      const page = z.array(draftSchema).safeParse(this.expectOk(answer, 'list COD drafts'));
      if (!page.success) throw new FiscalProviderError('Checkbox COD drafts are unreadable');
      const found = page.data.find((draft) => draft.ettnNumber === waybillNumber);
      if (found !== undefined) return found.id;
      if (page.data.length < DRAFT_PAGE) return null;
    }
  }

  async codDraft(draftId: string): Promise<CodDraftState> {
    const answer = await this.call(
      'GET',
      `/api/v1/ettn/${encodeURIComponent(draftId)}`,
      undefined,
      { license: true },
    );
    // Final for this draft only: the others can still be read (`recordLate`).
    const draft = draftSchema.safeParse(
      this.expectOk(answer, 'read a COD draft', { final: refusesDraft(answer) }),
    );
    if (!draft.success) {
      throw new FiscalProviderError('Checkbox COD draft is unreadable', { retryable: false });
    }
    const { status, receiptId } = draft.data;
    // `returned`: fiscalized, then returned by our own return receipt.
    if (['done', 'done_without_sms', 'returned'].includes(status) && receiptId) {
      return { status: 'fiscalized', receiptId };
    }
    if (status === 'receipt_error' || status === 'cancelled') {
      // Not `rawError`: it may quote the receipt (the customer's email).
      return { status: 'failed', reason: `cod_${status}` };
    }
    return { status: 'waiting' };
  }

  async deleteCodDraft(draftId: string): Promise<void> {
    const answer = await this.call(
      'DELETE',
      `/api/v1/ettn/${encodeURIComponent(draftId)}`,
      undefined,
      { license: true },
    );
    if (answer.status === 404) return;
    this.expectOk(answer, 'delete a COD draft');
  }

  /** The cashier's current shift; undefined when there is none (Checkbox answers `null`). */
  private async currentShift(): Promise<z.infer<typeof shiftSchema> | undefined> {
    const answer = await this.call('GET', '/api/v1/cashier/shift');
    if (answer.status === 404 || answer.body === null) return undefined;
    const shift = shiftSchema.safeParse(this.expectOk(answer, 'current shift'));
    if (!shift.success) throw new FiscalProviderError('Checkbox current shift is unreadable');
    return shift.data;
  }

  private async waitForShift(shiftId: string): Promise<void> {
    for (const delay of this.delays) {
      await sleep(delay);
      const answer = await this.call('GET', `/api/v1/shifts/${encodeURIComponent(shiftId)}`);
      const shift = shiftSchema.safeParse(this.expectOk(answer, 'read a shift'));
      if (shift.data?.status === 'OPENED') {
        this.logger.log({ shiftId }, 'Checkbox shift open');
        return;
      }
      if (shift.data?.status === 'CLOSED') {
        // A shift that closes while opening "cannot be opened" (vendor doc, "Shifts").
        throw new FiscalProviderError('Checkbox could not open the shift', { retryable: true });
      }
    }
    throw new FiscalProviderError('The Checkbox shift is not open yet', { retryable: true });
  }

  /** A signed-in call; signs in again once if Checkbox says the token is no longer valid. */
  private async call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    options: { license?: boolean } = {},
  ): Promise<Answer> {
    let token = (await this.options.tokens.get()) ?? (await this.signIn());
    let answer = await this.send(method, path, body, { token, license: options.license });
    if (
      answer.status === 401 &&
      errorSchema.safeParse(answer.body).data?.code === 'cashier.invalid_token'
    ) {
      await this.options.tokens.clear();
      token = await this.signIn();
      answer = await this.send(method, path, body, { token, license: options.license });
    }
    return answer;
  }

  private async signIn(): Promise<string> {
    const answer = await this.send(
      'POST',
      '/api/v1/cashier/signinPinCode',
      { pin_code: this.options.cashierPin },
      { license: true },
    );
    const token = tokenSchema.safeParse(this.expectOk(answer, 'sign in'));
    if (!token.success) throw new FiscalProviderError('Checkbox sign-in answer is unreadable');
    await this.options.tokens.set(token.data.access_token);
    this.logger.log('Checkbox cashier signed in');
    return token.data.access_token;
  }

  private async send(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body: unknown,
    auth: { token?: string; license?: boolean | undefined },
  ): Promise<Answer> {
    const headers: Record<string, string> = {
      'X-Client-Name': CLIENT_NAME,
      'X-Client-Version': CLIENT_VERSION,
    };
    if (auth.token !== undefined) headers.authorization = `Bearer ${auth.token}`;
    if (auth.license === true) headers['X-License-Key'] = this.options.licenseKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        // A redirect would take our key along to wherever it points (#605).
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new FiscalProviderError('Checkbox did not answer', { cause: error, code: NO_ANSWER });
    }
    const text = await response.text().catch(() => '');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Empty, cut off, or a maintenance page.
      parsed = undefined;
    }
    return { status: response.status, body: parsed };
  }

  /**
   * ADR 0032: Checkbox computes each line's `sum` itself and does not document its rounding.
   * Our lines are exact (fabric prices are multiples of 10 kopiykas per metre), so any line whose
   * `sum` differs from ours means its arithmetic is not ours: the receipt exists by now, so it
   * is reported for staff to check, with codes only, never names or emails.
   */
  private checkLineSums(receipt: FiscalReceiptRequest, body: unknown): void {
    const differing = differingLineSums(receipt, body);
    if (differing.length > 0) {
      this.logger.error(
        { receiptId: receipt.id, differing },
        'Checkbox line sums differ from ours',
      );
    }
  }

  private expectOk(answer: Answer, what: string, refusal = { final: false }): unknown {
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    throw this.failure(answer, what, refusal);
  }

  private failure(answer: Answer, what: string, refusal = { final: false }): FiscalProviderError {
    const code = errorCode(answer);
    // Never the body: it may echo what we sent (an email address).
    return new FiscalProviderError(
      `Checkbox refused to ${what}: HTTP ${String(answer.status)}${code === null ? '' : ` ${code}`}`,
      { retryable: !refusal.final, code, aboutRegister: REGISTER_CODES.test(code ?? '') },
    );
  }
}

function errorCode(answer: Answer): string | null {
  return errorSchema.safeParse(answer.body).data?.code ?? null;
}

function refusesReceipt(answer: Answer): boolean {
  return answer.status === 422 || RECEIPT_REFUSALS.has(errorCode(answer) ?? '');
}

/**
 * Unlike a receipt, a draft refused for an unknown reason is final: staff hear of it at once, while
 * the parcel is still on its way, and a new waybill gets a new draft (#423 M5).
 */
function refusesDraft(answer: Answer): boolean {
  return (
    answer.status < 500 &&
    !NOT_ABOUT_THE_DRAFT.includes(answer.status) &&
    !REGISTER_CODES.test(errorCode(answer) ?? '')
  );
}

/** `POST /api/v1/receipts/sell` (docs/vendor/checkbox/api.md, "Sale and return"). */
export function sellPayload(receipt: FiscalReceiptRequest): Record<string, unknown> {
  return {
    id: receipt.id,
    ...goodsAndDiscount(receipt),
    payments: [
      {
        type: 'CASHLESS',
        value: receipt.cardPayment,
        label: receipt.byBankTransfer === true ? TRANSFER_PAYMENT_LABEL : CARD_PAYMENT_LABEL,
      },
    ],
    ...(receipt.email !== null && { delivery: { email: receipt.email } }),
    ...(receipt.relatedReceiptId !== null && { related_receipt_id: receipt.relatedReceiptId }),
  };
}

/**
 * `POST /api/v1/ettn` (docs/vendor/checkbox/api.md, "Nova Poshta waybill receipts"): the sale
 * receipt's goods and discount, paid by one `ETTN` payment equal to the waybill's COD amount.
 */
export function codDraftPayload(
  receipt: FiscalReceiptRequest,
  waybillNumber: string,
): Record<string, unknown> {
  return {
    receipt_body: {
      ...goodsAndDiscount(receipt),
      payments: [
        { type: 'ETTN', label: COD_PAYMENT_LABEL, value: receipt.cardPayment, ettn: waybillNumber },
      ],
      ...(receipt.email !== null && { delivery: { emails: [receipt.email] } }),
    },
    provider: 'novapost',
  };
}

/** The lines and the receipt-wide discount, the same on a receipt and on a COD draft. */
function goodsAndDiscount(receipt: FiscalReceiptRequest): Record<string, unknown> {
  const tax = receipt.taxCodes.length === 0 ? {} : { tax: [...receipt.taxCodes] };
  return {
    goods: receipt.lines.map((line) => ({
      good: { code: line.code, name: line.name, price: checkboxPrice(line), ...tax },
      quantity: checkboxQuantity(line),
      is_return: receipt.kind === 'return',
    })),
    ...(receipt.discount > 0 && {
      discounts: [
        {
          type: 'DISCOUNT',
          mode: 'VALUE',
          value: receipt.discount,
          // Every code on the receipt, or the tax would not shrink with the discount.
          ...(receipt.taxCodes.length > 0 && { tax_codes: [...receipt.taxCodes] }),
        },
      ],
    }),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
