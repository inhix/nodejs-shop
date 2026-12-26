import { setTimeout as sleep } from 'node:timers/promises';

import type { WaybillPrintFormat } from '@shop/contracts';
import { z } from 'zod';

import { CARRIER_CALL_LIMIT_MS } from '../shipping-provider.js';
import type {
  CarrierRecipient,
  CreatedWaybill,
  DirectoryCity,
  DirectoryPage,
  DirectoryPoint,
  NewWaybill,
  ShippingProvider,
  TrackedParcel,
  WaybillRecipient,
} from '../shipping-provider.js';
import { ShippingProviderError } from '../shipping-provider.js';
import {
  novaPoshtaCitySchema,
  novaPoshtaPointSchema,
  toDirectoryCity,
  toDirectoryPoint,
} from './nova-poshta-directory.js';

/**
 * Our own Nova Poshta client (ADR 0020), written from docs/vendor/nova-poshta/api.md. One JSON
 * endpoint for every method; **every answer is HTTP 200**, so failures are read from the body
 * (`success`, `errorCodes`). The API key travels in the request body: bodies are never logged,
 * and errors carry Nova Poshta's codes only. Printing is the exception: the key is in the address
 * (see `printWaybills`).
 */

/** "Document already deleted": a repeated delete is done, not an error (#251). */
export const ALREADY_DELETED = '20002102170';

/** A directory page is large; past this one request counts as failed. */
const TIMEOUT_MS = 30_000;

/**
 * Network errors raised before the request left this machine: Nova Poshta surely did nothing.
 * Anything else (a timeout, a reset) may come after it got the request.
 */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/** Rate limiting: "To many requests", with "Try again after 0.5 seconds" in `info`. */
export const RATE_LIMITED = '20000401501';

/** How often one call is tried again after rate limiting before it gives up. */
const RATE_LIMIT_RETRIES = 5;

/** The longest wait the client accepts from "Try again after N seconds". */
const MAX_RATE_LIMIT_WAIT_MS = 10_000;

/** Used when the answer names no wait. */
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;

/** Page sizes: 5,000 cities in one call worked; warehouses were rate-limited after 500. */
export const CITY_PAGE_SIZE = 1_000;
export const POINT_PAGE_SIZE = 500;

const envelopeSchema = z.object({
  success: z.boolean(),
  data: z.array(z.unknown()),
  errorCodes: z.array(z.string()).default([]),
  info: z.unknown(),
});

/** `Counterparty.save`, as observed (docs/vendor/nova-poshta/api.md, "Recipient"). */
const recipientSchema = z.object({
  Ref: z.string().min(1),
  ContactPerson: z.object({ data: z.array(z.object({ Ref: z.string().min(1) })).min(1) }),
});

/** `InternetDocument.save`. */
const waybillSchema = z.object({
  Ref: z.string().min(1),
  IntDocNumber: z.string().min(1),
  CostOnSite: z.union([z.string(), z.number()]).optional(),
  EstimatedDeliveryDate: z.string().optional(),
});

/** One `getStatusDocuments` row: only the fields tracking uses (no personal data). */
const trackedSchema = z.object({
  Number: z.union([z.string(), z.number()]).transform(String),
  StatusCode: z.union([z.string(), z.number()]).transform(String),
  Status: z.string(),
  LastCreatedOnTheBasisNumber: z.string().nullish(),
});

/** "Метод дозволяє переглядати інформацію одночасно до 100 відправлень." */
export const TRACKING_BATCH = 100;

/** `info` is `{ totalCount }` on paged lists and a list of strings on errors. */
const totalSchema = z.object({ totalCount: z.coerce.number().int().nonnegative() });
const infoLinesSchema = z.array(z.string());

/** Where Nova Poshta's printable files are (docs/vendor/nova-poshta/api.md, "Printing"). */
export const OFFICIAL_PRINT_URL = 'https://my.novaposhta.ua';

/** The shop's own references for waybills (docs/vendor/nova-poshta/api.md, "sender"). */
export interface NovaPoshtaSender {
  readonly ref: string;
  readonly contactRef: string;
  readonly cityRef: string;
  /** The sending branch's warehouse ref. */
  readonly addressRef: string;
  /** E.164. */
  readonly phone: string;
}

export interface NovaPoshtaOptions {
  readonly baseUrl: string;
  /** Where labels and waybills to print come from; `baseUrl` when left out, as for the fake. */
  readonly printUrl?: string;
  /** Sent in every request body; never logged. */
  readonly apiKey: string;
  /** Needed for waybills only; the directory sync works without it. */
  readonly sender?: NovaPoshtaSender;
  /** Tests replace the wait after rate limiting. */
  readonly wait?: (ms: number) => Promise<unknown>;
}

export class NovaPoshtaProvider implements ShippingProvider {
  readonly carrier = 'nova_poshta' as const;

  get canCreateWaybills(): boolean {
    return this.options.sender !== undefined;
  }

  private readonly wait: (ms: number) => Promise<unknown>;

  constructor(private readonly options: NovaPoshtaOptions) {
    this.wait = options.wait ?? sleep;
  }

  async listCities(page: number): Promise<DirectoryPage<DirectoryCity>> {
    const answer = await this.call('Address', 'getCities', {
      Page: String(page),
      Limit: String(CITY_PAGE_SIZE),
    });
    return readPage('Address.getCities', answer, (row) => {
      const city = novaPoshtaCitySchema.safeParse(row);
      return city.success ? toDirectoryCity(city.data) : undefined;
    });
  }

  async listPoints(page: number): Promise<DirectoryPage<DirectoryPoint>> {
    const answer = await this.call('Address', 'getWarehouses', {
      Page: String(page),
      Limit: String(POINT_PAGE_SIZE),
    });
    return readPage('Address.getWarehouses', answer, (row) => {
      const point = novaPoshtaPointSchema.safeParse(row);
      return point.success ? toDirectoryPoint(point.data) : undefined;
    });
  }

  /** `Counterparty.save` for a private-person recipient (an empty paternal name is accepted). */
  async createRecipient(recipient: WaybillRecipient): Promise<CarrierRecipient> {
    const answer = await this.call('CounterpartyGeneral', 'save', {
      LastName: recipient.lastName,
      FirstName: recipient.firstName,
      MiddleName: recipient.paternalName ?? '',
      Phone: recipient.phone.replace(/^\+/, ''),
      CounterpartyType: 'PrivatePerson',
      CounterpartyProperty: 'Recipient',
    });
    const created = recipientSchema.safeParse(answer.data[0]);
    if (!created.success) throw nonsense('CounterpartyGeneral.save');
    const contact = created.data.ContactPerson.data[0];
    // Checked by the schema: at least one contact person.
    if (contact === undefined) throw nonsense('CounterpartyGeneral.save');
    return { recipientRef: created.data.Ref, contactRef: contact.Ref };
  }

  /**
   * `InternetDocument.save` by references, recipient paying cash (ADR 0020). A branch parcel
   * carries `VolumeGeneral`; a locker parcel `OptionsSeat`, as its page requires (the catalogue
   * allows `OptionsSeat` with `Parcel` only there).
   */
  async createWaybill(waybill: NewWaybill): Promise<CreatedWaybill> {
    const weight = kilograms(waybill.weightGrams);
    const volume = cubicMetres(waybill.lengthCm, waybill.widthCm, waybill.heightCm);
    // Nova Poshta limits a locker parcel side by side (width 40, length 60, height 30 cm), and staff
    // may have measured the box lying another way (#470 S6).
    const [height, width, length] = [waybill.lengthCm, waybill.widthCm, waybill.heightCm].sort(
      (a, b) => a - b,
    );
    const answer = await this.call('InternetDocumentGeneral', 'save', {
      PayerType: 'Recipient',
      PaymentMethod: 'Cash',
      DateTime: kyivDate(waybill.sendDate),
      CargoType: 'Parcel',
      Weight: weight,
      ServiceType: 'WarehouseWarehouse',
      SeatsAmount: '1',
      Description: waybill.description,
      Cost: String(Math.ceil(waybill.declaredValue / 100)),
      CitySender: this.sender().cityRef,
      Sender: this.sender().ref,
      SenderAddress: this.sender().addressRef,
      ContactSender: this.sender().contactRef,
      SendersPhone: this.sender().phone.replace(/^\+/, ''),
      CityRecipient: waybill.cityRef,
      Recipient: waybill.recipient.recipientRef,
      RecipientAddress: waybill.pointRef,
      ContactRecipient: waybill.recipient.contactRef,
      RecipientsPhone: waybill.recipientPhone.replace(/^\+/, ''),
      ...(waybill.toLocker
        ? {
            OptionsSeat: [
              {
                volumetricVolume: volume,
                volumetricWidth: String(width),
                volumetricLength: String(length),
                volumetricHeight: String(height),
                weight,
              },
            ],
          }
        : { VolumeGeneral: volume }),
      ...(waybill.codAmount !== null && { AfterpaymentOnGoodsCost: hryvnias(waybill.codAmount) }),
    });
    const created = waybillSchema.safeParse(answer.data[0]);
    if (!created.success) throw nonsense('InternetDocumentGeneral.save');
    return {
      ref: created.data.Ref,
      number: created.data.IntDocNumber,
      deliveryCost: kopiykas(created.data.CostOnSite),
      estimatedDeliveryDate: isoDate(created.data.EstimatedDeliveryDate),
    };
  }

  /** `InternetDocument.delete` by the waybill's `Ref` (docs/vendor/nova-poshta/api.md). */
  async deleteWaybill(ref: string): Promise<void> {
    try {
      await this.call('InternetDocumentGeneral', 'delete', { DocumentRefs: ref });
    } catch (error) {
      if (error instanceof ShippingProviderError && error.codes.includes(ALREADY_DELETED)) return;
      throw error;
    }
  }

  /**
   * `TrackingDocument.getStatusDocuments` for up to 100 waybills, with the sender's phone so the
   * full data comes back. Only number, status and the basis waybill are read.
   */
  async track(numbers: readonly string[]): Promise<TrackedParcel[]> {
    if (numbers.length === 0) return [];
    if (numbers.length > TRACKING_BATCH)
      throw new Error(`At most ${String(TRACKING_BATCH)} waybills`);
    const phone = this.options.sender?.phone.replace(/^\+/, '') ?? '';
    const answer = await this.call('TrackingDocumentGeneral', 'getStatusDocuments', {
      Documents: numbers.map((number) => ({ DocumentNumber: number, Phone: phone })),
    });
    return answer.data.flatMap((row) => {
      const parsed = trackedSchema.safeParse(row);
      if (!parsed.success) return [];
      const basis = parsed.data.LastCreatedOnTheBasisNumber?.trim() ?? '';
      return [
        {
          number: parsed.data.Number,
          statusCode: parsed.data.StatusCode,
          status: parsed.data.Status,
          basisNumber: basis === '' ? null : basis,
        },
      ];
    });
  }

  /**
   * A file from `my.novaposhta.ua`, not a method of the API: **the key is part of the address**, so
   * the address stays in here: no error names it or keeps the failure `fetch` threw. What Nova
   * Poshta answers for a wrong key or an unknown waybill is not documented, so only a real PDF
   * counts, and a redirect (to a sign-in page, say) is not followed.
   */
  async printWaybills(numbers: readonly string[], format: WaybillPrintFormat): Promise<Buffer> {
    if (numbers.length === 0 || !numbers.every((number) => /^\d+$/.test(number))) {
      throw new Error('Waybill numbers to print are digits only');
    }
    const fail = (what: string, retryable: boolean) =>
      new ShippingProviderError('nova_poshta', `Nova Poshta ${what} for printing ${format}`, {
        retryable,
      });
    let response: Response;
    let file: Buffer;
    try {
      response = await fetch(
        (this.options.printUrl ?? this.options.baseUrl) +
          printPath(numbers, format, encodeURIComponent(this.options.apiKey)),
        { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) },
      );
      file = Buffer.from(await response.arrayBuffer());
    } catch {
      throw fail('did not answer', true);
    }
    if (!response.ok) {
      throw fail(`answered HTTP ${String(response.status)}`, response.status >= 500);
    }
    if (!file.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw fail('sent no PDF', false);
    return file;
  }

  private sender(): NovaPoshtaSender {
    if (this.options.sender === undefined) {
      throw new ShippingProviderError('nova_poshta', 'The shop has no Nova Poshta sender set up');
    }
    return this.options.sender;
  }

  /**
   * One API call; retries rate limiting after the wait Nova Poshta names. Settles within
   * `CARRIER_CALL_LIMIT_MS` all told: a wait that would pass it is not taken, and the last request
   * gets only the time left.
   */
  async call(
    modelName: string,
    calledMethod: string,
    methodProperties: Record<string, unknown>,
  ): Promise<Answer> {
    const method = `${modelName}.${calledMethod}`;
    const deadline = Date.now() + CARRIER_CALL_LIMIT_MS;
    for (let attempt = 0; ; attempt += 1) {
      const timeoutMs = Math.min(TIMEOUT_MS, deadline - Date.now());
      const answer = await this.post(
        method,
        { modelName, calledMethod, methodProperties },
        timeoutMs,
      );
      if (answer.success) return answer;
      const waitMs = rateLimitWaitMs(answer.info);
      if (
        answer.errorCodes.includes(RATE_LIMITED) &&
        attempt < RATE_LIMIT_RETRIES &&
        Date.now() + waitMs < deadline
      ) {
        await this.wait(waitMs);
        continue;
      }
      const codes = answer.errorCodes.join(', ') || 'no code';
      throw new ShippingProviderError('nova_poshta', `Nova Poshta refused ${method}: ${codes}`, {
        // Still rate-limited after every retry: the same call may work later.
        retryable: answer.errorCodes.includes(RATE_LIMITED),
        codes: answer.errorCodes,
      });
    }
  }

  private async post(
    method: string,
    request: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Answer> {
    if (timeoutMs <= 0) {
      throw new ShippingProviderError('nova_poshta', `No time left to call ${method}`, {
        retryable: true,
      });
    }
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.options.baseUrl}/v2.0/json/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: this.options.apiKey, ...request }),
        // A redirect would take our key along to wherever it points (#605).
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw new ShippingProviderError('nova_poshta', `Nova Poshta did not answer ${method}`, {
        cause: error,
        retryable: true,
        outcomeUnknown: !neverSent(error),
      });
    }
    if (!response.ok) {
      // Nova Poshta itself always answers 200: other codes come from what stands in front of it.
      // 429 and 503 turn the request away; a 500, 502 or 504 may come after it was carried out.
      const turnedAway = response.status === 429 || response.status === 503;
      throw new ShippingProviderError(
        'nova_poshta',
        `Nova Poshta answered ${method} with HTTP ${String(response.status)}`,
        {
          retryable: response.status >= 500 || response.status === 429,
          outcomeUnknown: response.status >= 500 && !turnedAway,
        },
      );
    }
    const answer = envelopeSchema.safeParse(safeJson(text));
    if (!answer.success) throw nonsense(method);
    return answer.data;
  }
}

/** The addresses of docs/vendor/nova-poshta/api.md, "Printing"; they differ for one and several. */
function printPath(numbers: readonly string[], format: WaybillPrintFormat, key: string): string {
  const one = numbers.length === 1;
  const each = numbers.map((number) => `orders[]/${number}`).join('/');
  const orders = one ? each : `orders/${numbers.join(',')}`;
  switch (format) {
    case 'labels_a4':
      return `/orders/printMarking85x85/${orders}/type/pdf8/apiKey/${key}`;
    case 'labels_100x100':
      return `/orders/printMarking100x100/${orders}/type/pdf/${one ? `apiKey/${key}/zebra` : `zebra/zebra/apiKey/${key}`}`;
    case 'waybills':
      return `/orders/printDocument/${each}/type/pdf/apiKey/${key}`;
  }
}

type Answer = z.infer<typeof envelopeSchema>;

/** An answer we cannot read: Nova Poshta may well have done the work. */
const nonsense = (method: string) =>
  new ShippingProviderError('nova_poshta', `Nova Poshta answered ${method} with nonsense`, {
    retryable: true,
    outcomeUnknown: true,
  });

/** Whether a failed `fetch` never sent the request (DNS failure, connection refused). */
function neverSent(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ('code' in cause && typeof cause.code === 'string' && NOT_SENT_CODES.has(cause.code)) {
      return true;
    }
  }
  return false;
}

/** Grams as kilograms for Nova Poshta: `500` → `"0.5"`. */
export function kilograms(grams: number): string {
  return String(grams / 1000);
}

/** The parcel's volume in m³, at least Nova Poshta's minimum of 0.0004. */
export function cubicMetres(lengthCm: number, widthCm: number, heightCm: number): string {
  const volume = (lengthCm * widthCm * heightCm) / 1_000_000;
  return String(Math.max(Number(volume.toFixed(4)), 0.0004));
}

/** Kopiykas as an exact hryvnia string: `100500` → `"1005"`, `100550` → `"1005.50"`. */
export function hryvnias(kopiykas: number): string {
  const whole = Math.trunc(kopiykas / 100);
  const rest = kopiykas % 100;
  return rest === 0 ? String(whole) : `${String(whole)}.${String(rest).padStart(2, '0')}`;
}

/** Nova Poshta's money strings (`"45"`, `"45.5"`) as kopiykas; null when absent. */
function kopiykas(value: string | number | undefined): number | null {
  if (value === undefined || value === '') return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (match === null) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** `дд.мм.рррр` as of Kyiv, Nova Poshta's calendar. */
export function kyivDate(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('day')}.${part('month')}.${part('year')}`;
}

/** `дд.мм.рррр` (optionally with a time) → `YYYY-MM-DD`; null otherwise. */
function isoDate(value: string | undefined): string | null {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(value ?? '');
  return match === null ? null : `${match[3] ?? ''}-${match[2] ?? ''}-${match[1] ?? ''}`;
}

/** The one field read from a row that is otherwise unreadable. */
const refSchema = z.object({ Ref: z.string().min(1) });

function readPage<T>(
  method: string,
  answer: Answer,
  read: (row: unknown) => T | undefined,
): DirectoryPage<T> {
  // Without it nobody knows whether more pages follow (#470 S11).
  const total = totalSchema.safeParse(answer.info).data?.totalCount;
  if (total === undefined) throw nonsense(method);
  const items: T[] = [];
  const skippedRefs: string[] = [];
  for (const row of answer.data) {
    const item = read(row);
    if (item !== undefined) {
      items.push(item);
      continue;
    }
    const ref = refSchema.safeParse(row).data?.Ref;
    if (ref !== undefined) skippedRefs.push(ref);
  }
  return { items, total, skipped: answer.data.length - items.length, skippedRefs };
}

/** "Try again after 0.5 seconds" in `info`, capped; the default when there is none. */
export function rateLimitWaitMs(info: unknown): number {
  const lines = infoLinesSchema.safeParse(info).data ?? [];
  for (const line of lines) {
    const seconds = /after\s+(\d+(?:\.\d+)?)\s+second/i.exec(line)?.[1];
    if (seconds !== undefined) {
      return Math.min(Math.ceil(Number(seconds) * 1_000), MAX_RATE_LIMIT_WAIT_MS);
    }
  }
  return DEFAULT_RATE_LIMIT_WAIT_MS;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
