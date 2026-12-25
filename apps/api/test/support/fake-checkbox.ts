import { randomUUID } from 'node:crypto';

import { http, HttpResponse } from 'msw/http';
import type { HttpHandler } from 'msw';

export const FAKE_CHECKBOX_URL = 'https://checkbox.test';
export const FAKE_LICENSE_KEY = 'test-license-key';
export const FAKE_CASHIER_PIN = '1234';

type ReceiptPlan = 'done' | 'error' | 'stuck' | 'busy-once';

/** A Nova Poshta waybill draft (#303); statuses in lower case, as the wiki shows them. */
export interface FakeCodDraft {
  readonly id: string;
  readonly ettnNumber: string;
  readonly body: Record<string, unknown>;
  status: 'created' | 'done' | 'receipt_error' | 'cancelled' | 'returned';
  receiptId: string | null;
}

interface FakeReceipt {
  readonly id: string;
  readonly payload: Record<string, unknown>;
  status: 'CREATED' | 'DONE' | 'ERROR';
  reads: number;
  plan: ReceiptPlan;
}

/**
 * Checkbox as docs/vendor/checkbox/api.md describes it, for tests (#259): PIN sign-in with the
 * license key, the current shift, opening a shift (`CREATED`, then `OPENED` on the next read),
 * receipts by our ID (`receipt.already_exists` on a repeat) and their status, register info.
 * Every request must carry `X-Client-Name` and `X-Client-Version`.
 */
export class FakeCheckbox {
  isTest = true;
  /** How the next created receipts behave. */
  plan: ReceiptPlan = 'done';
  /** Answer every sell with this status and code instead (e.g. 403 receipts limit, 503). */
  sellFailure: { status: number; code?: string } | undefined;
  /** The next open finds a shift another worker just opened, and is refused. */
  openedElsewhere = false;
  /** Refuse the next closes with this code, as while a transaction is unfinished. */
  closeRefusals = 0;
  closes = 0;
  readonly tokens = new Set<string>();
  readonly receipts = new Map<string, FakeReceipt>();
  signIns = 0;
  shiftOpens = 0;
  /** Requests to open one, refused ones included. */
  shiftOpenRequests = 0;
  /** How long the answer about the current shift is on its way: it may be old on arrival. */
  shiftAnswerMs = 0;
  sells = 0;
  readonly drafts = new Map<string, FakeCodDraft>();
  draftCreates = 0;
  draftDeletes = 0;
  /** The next draft is created, but its answer is lost (a 503), as on a timeout. */
  loseNextDraftAnswer = false;
  /** Refuse every new draft with this code. */
  draftRefusal: string | undefined;
  /** Statuses in capitals, as the OpenAPI document spells them (the wiki uses lower case). */
  capitalStatuses = false;
  /** Runs while a draft is being deleted, as another worker would. */
  duringDraftDelete: (() => Promise<void>) | undefined;
  private shift: { id: string; status: 'CREATED' | 'OPENED' | 'CLOSING' | 'CLOSED' } | undefined;

  /** The current shift's status, for assertions. */
  get shiftStatus(): string | undefined {
    return this.shift?.status;
  }

  /** A shift already open, as left by an earlier day. */
  openShift(): void {
    this.shift = { id: randomUUID(), status: 'OPENED' };
  }

  /** Drops every token, as if Checkbox revoked them. */
  revokeTokens(): void {
    this.tokens.clear();
  }

  /** A receipt Checkbox already has, as after a create whose answer was lost. */
  preload(id: string, payload: Record<string, unknown> = {}): void {
    this.receipts.set(id, { id, payload, status: 'DONE', reads: 0, plan: 'done' });
  }

  /** The draft registered under this waybill, if any. */
  draftFor(waybillNumber: string): FakeCodDraft | undefined {
    return [...this.drafts.values()].find((draft) => draft.ettnNumber === waybillNumber);
  }

  /** The customer collected the parcel: Checkbox fiscalizes the draft under its own receipt ID. */
  collect(waybillNumber: string): string {
    const draft = this.draftFor(waybillNumber);
    if (draft === undefined) throw new Error(`No draft for ${waybillNumber}`);
    const receiptId = randomUUID();
    draft.status = 'done';
    draft.receiptId = receiptId;
    this.preload(receiptId, draft.body);
    return receiptId;
  }

  /** The customer refused the parcel, or Checkbox failed to issue the receipt. */
  settleDraft(waybillNumber: string, status: 'cancelled' | 'receipt_error'): void {
    const draft = this.draftFor(waybillNumber);
    if (draft === undefined) throw new Error(`No draft for ${waybillNumber}`);
    draft.status = status;
  }

  /** Makes stuck receipts finish. */
  finishStuck(): void {
    for (const receipt of this.receipts.values()) {
      if (receipt.plan === 'stuck') receipt.plan = 'done';
    }
  }

  handlers(): HttpHandler[] {
    const base = `${FAKE_CHECKBOX_URL}/api/v1`;
    return [
      http.post(`${base}/cashier/signinPinCode`, async ({ request }) => {
        const refused = this.clientHeaders(request) ?? this.license(request);
        if (refused) return refused;
        const body = (await request.json()) as { pin_code?: string };
        if (body.pin_code !== FAKE_CASHIER_PIN) {
          return HttpResponse.json(
            { code: 'cashier.invalid_credentials', message: 'no' },
            { status: 403 },
          );
        }
        const token = `token-${randomUUID()}`;
        this.tokens.add(token);
        this.signIns += 1;
        return HttpResponse.json({ access_token: token, token_type: 'bearer' });
      }),
      http.get(`${base}/cash-registers/info`, ({ request }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        return HttpResponse.json({
          id: 'register-1',
          fiscal_number: '4000000000',
          is_test: this.isTest,
          offline_mode: false,
          has_shift: this.shift?.status === 'OPENED',
        });
      }),
      http.get(`${base}/cashier/shift`, async ({ request }) => {
        const refused = this.auth(request);
        if (refused) return refused;
        const answer = HttpResponse.json(this.shift ?? null);
        await new Promise((resolve) => setTimeout(resolve, this.shiftAnswerMs));
        return answer;
      }),
      http.post(`${base}/shifts`, ({ request }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        this.shiftOpenRequests += 1;
        if (this.openedElsewhere) {
          this.openedElsewhere = false;
          this.shiftOpens += 1;
          this.shift = { id: randomUUID(), status: 'CREATED' };
        }
        if (this.shift?.status === 'OPENED' || this.shift?.status === 'CREATED') {
          return HttpResponse.json(
            { code: 'shift.already_opened', message: 'open' },
            { status: 400 },
          );
        }
        this.shiftOpens += 1;
        this.shift = { id: randomUUID(), status: 'CREATED' };
        return HttpResponse.json(this.shift, { status: 202 });
      }),
      http.get(`${base}/shifts/:id`, ({ request, params }) => {
        const refused = this.auth(request);
        if (refused) return refused;
        const shift = this.shift;
        if (shift === undefined || shift.id !== params.id) {
          return HttpResponse.json({ message: 'no' }, { status: 404 });
        }
        // Signed and delivered by the next read.
        if (shift.status === 'CREATED' || shift.status === 'CLOSING') {
          const answer = HttpResponse.json({ ...shift });
          shift.status = shift.status === 'CREATED' ? 'OPENED' : 'CLOSED';
          return answer;
        }
        return HttpResponse.json(shift);
      }),
      http.post(`${base}/shifts/close`, ({ request }) => {
        const refused = this.auth(request);
        if (refused) return refused;
        if (this.closeRefusals > 0) {
          this.closeRefusals -= 1;
          return HttpResponse.json(
            { code: 'cash_register.is_not_ready', message: 'unfinished transactions' },
            { status: 400 },
          );
        }
        if (this.shift?.status !== 'OPENED') {
          return HttpResponse.json(
            { code: 'shift.not_opened', message: 'no shift' },
            { status: 400 },
          );
        }
        this.closes += 1;
        this.shift.status = 'CLOSING';
        return HttpResponse.json({ ...this.shift }, { status: 202 });
      }),
      http.post(`${base}/receipts/sell`, async ({ request }) => {
        const refused = this.auth(request);
        if (refused) return refused;
        this.sells += 1;
        if (this.sellFailure !== undefined) {
          return HttpResponse.json(
            { code: this.sellFailure.code, message: 'refused' },
            { status: this.sellFailure.status },
          );
        }
        if (this.shift?.status !== 'OPENED') {
          return HttpResponse.json(
            { code: 'shift.not_opened', message: 'no shift' },
            { status: 400 },
          );
        }
        const payload = (await request.json()) as Record<string, unknown>;
        const id = String(payload.id);
        // A return of a COD receipt turns its draft `returned` (wiki, #303).
        for (const draft of this.drafts.values()) {
          if (draft.receiptId !== null && draft.receiptId === payload.related_receipt_id) {
            draft.status = 'returned';
          }
        }
        // A return must point at a sale Checkbox knows (`receipt.related_not_found`).
        const related = payload.related_receipt_id;
        if (typeof related === 'string' && !this.receipts.has(related)) {
          return HttpResponse.json(
            { code: 'receipt.related_not_found', message: 'no sale' },
            { status: 400 },
          );
        }
        if (this.receipts.has(id)) {
          return HttpResponse.json(
            { code: 'receipt.already_exists', message: 'exists' },
            { status: 400 },
          );
        }
        this.receipts.set(id, { id, payload, status: 'CREATED', reads: 0, plan: this.plan });
        return HttpResponse.json({ id, status: 'CREATED' }, { status: 201 });
      }),
      http.post(`${base}/ettn`, async ({ request }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        const body = (await request.json()) as {
          receipt_body?: { payments?: { type?: string; ettn?: string; value?: number }[] };
        };
        const payment = body.receipt_body?.payments?.[0];
        if (payment?.type !== 'ETTN' || !payment.ettn) {
          return HttpResponse.json({ message: 'payments[0] must be ETTN' }, { status: 422 });
        }
        if (this.draftRefusal !== undefined) {
          return HttpResponse.json(
            { code: this.draftRefusal, message: 'refused' },
            { status: 400 },
          );
        }
        this.draftCreates += 1;
        const draft: FakeCodDraft = {
          id: randomUUID(),
          ettnNumber: payment.ettn,
          body,
          status: 'created',
          receiptId: null,
        };
        this.drafts.set(draft.id, draft);
        if (this.loseNextDraftAnswer) {
          this.loseNextDraftAnswer = false;
          return HttpResponse.json({ message: 'unavailable' }, { status: 503 });
        }
        return HttpResponse.json(this.draftView(draft));
      }),
      http.get(`${base}/ettn`, ({ request }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        const query = new URL(request.url).searchParams;
        if (!query.get('date_from')) {
          return HttpResponse.json({ message: 'test expects date_from' }, { status: 422 });
        }
        const offset = Number(query.get('offset') ?? 0);
        const limit = Number(query.get('limit') ?? 25);
        return HttpResponse.json(
          [...this.drafts.values()].slice(offset, offset + limit).map((d) => this.draftView(d)),
        );
      }),
      http.get(`${base}/ettn/:id`, ({ request, params }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        const draft = this.drafts.get(String(params.id));
        if (draft === undefined) return HttpResponse.json({ message: 'no' }, { status: 404 });
        return HttpResponse.json(this.draftView(draft));
      }),
      http.delete(`${base}/ettn/:id`, async ({ request, params }) => {
        const refused = this.auth(request) ?? this.license(request);
        if (refused) return refused;
        await this.duringDraftDelete?.();
        const draft = this.drafts.get(String(params.id));
        if (draft === undefined) return HttpResponse.json({ message: 'no' }, { status: 404 });
        // "ЕТТН має бути у статусі 'скасовано' (cancelled) або 'створено' (created)".
        if (draft.status !== 'created' && draft.status !== 'cancelled') {
          return HttpResponse.json({ message: 'not deletable' }, { status: 400 });
        }
        this.drafts.delete(draft.id);
        this.draftDeletes += 1;
        return new HttpResponse('""', { status: 200 });
      }),
      http.get(`${base}/receipts/:id`, ({ request, params }) => {
        const refused = this.auth(request);
        if (refused) return refused;
        const receipt = this.receipts.get(String(params.id));
        if (receipt === undefined) return HttpResponse.json({ message: 'no' }, { status: 404 });
        receipt.reads += 1;
        if (receipt.plan === 'busy-once' && receipt.reads === 1) {
          return HttpResponse.json({ message: 'Вказаний чек створюється' }, { status: 429 });
        }
        if (receipt.status === 'CREATED' && receipt.plan !== 'stuck') {
          receipt.status = receipt.plan === 'error' ? 'ERROR' : 'DONE';
        }
        return HttpResponse.json({
          id: receipt.id,
          status: receipt.status,
          ...(receipt.status === 'DONE' && {
            fiscal_code: `FC-${receipt.id.slice(0, 8)}`,
            fiscal_date: '2026-12-16T10:00:00.000000+02:00',
            tax_url: `https://cabinet.tax.gov.ua/cashregs/check?id=${receipt.id}`,
          }),
        });
      }),
    ];
  }

  private draftView(draft: FakeCodDraft): Record<string, unknown> {
    return {
      id: draft.id,
      ettnNumber: draft.ettnNumber,
      status: this.capitalStatuses ? draft.status.toUpperCase() : draft.status,
      receiptId: draft.receiptId,
      returnReceiptId: null,
      rawError: draft.status === 'receipt_error' ? 'Помилка' : null,
      totalSum: (draft.body.receipt_body as { payments: { value: number }[] }).payments[0]?.value,
      lastCheckDate: '2026-12-19T10:00:00+02:00',
      dateCreated: '2026-12-19T10:00:00+02:00',
    };
  }

  private clientHeaders(request: Request): Response | undefined {
    if (!request.headers.get('x-client-name') || !request.headers.get('x-client-version')) {
      return HttpResponse.json(
        { message: 'X-Client-Name and X-Client-Version are required' },
        { status: 400 },
      );
    }
    return undefined;
  }

  private license(request: Request): Response | undefined {
    if (request.headers.get('x-license-key') !== FAKE_LICENSE_KEY) {
      return HttpResponse.json(
        { code: 'cash_register.invalid_license_key', message: 'no' },
        { status: 401 },
      );
    }
    return undefined;
  }

  private auth(request: Request): Response | undefined {
    const refused = this.clientHeaders(request);
    if (refused) return refused;
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (token === undefined || !this.tokens.has(token)) {
      return HttpResponse.json({ code: 'cashier.invalid_token', message: 'no' }, { status: 401 });
    }
    return undefined;
  }
}
