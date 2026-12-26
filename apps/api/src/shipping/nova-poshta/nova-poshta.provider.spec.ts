import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { inspect } from 'node:util';

import { passthrough } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CARRIER_CALL_LIMIT_MS, ShippingProviderError } from '../shipping-provider.js';
import {
  CITY_PAGE_SIZE,
  cubicMetres,
  hryvnias,
  kilograms,
  kyivDate,
  NovaPoshtaProvider,
  POINT_PAGE_SIZE,
  rateLimitWaitMs,
} from './nova-poshta.provider.js';
import type { NewWaybill } from '../shipping-provider.js';

const BASE_URL = 'https://novaposhta.test';
const ENDPOINT = `${BASE_URL}/v2.0/json/`;
const API_KEY = 'np-test-key-never-logged';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`../../../test/fixtures/nova-poshta/${name}`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
}

const CITIES = fixture('cities-page.json');
const WAREHOUSES = fixture('warehouses-page.json');
const RATE_LIMITED = fixture('rate-limited.json');
const LIMIT_ERROR = fixture('limit-error.json');
const RECIPIENT = fixture('counterparty-save.json');
const WAYBILL = fixture('waybill-save.json');

const SENDER = {
  ref: 'sender-ref',
  contactRef: 'sender-contact-ref',
  cityRef: 'sender-city-ref',
  addressRef: 'sender-branch-ref',
  phone: '+380671112233',
};

interface SentRequest {
  apiKey: string;
  modelName: string;
  calledMethod: string;
  methodProperties: Record<string, unknown>;
}

/** A local port nothing listens on: connecting to it is refused. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no TCP port');
  return address.port;
}

describe('NovaPoshtaProvider (fake Nova Poshta)', () => {
  const server = setupServer();
  const sent: SentRequest[] = [];
  const waits: number[] = [];
  const provider = new NovaPoshtaProvider({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    sender: SENDER,
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });

  /** Answers each call with the next body in `answers`, recording what was sent. */
  function answerWith(...answers: (Record<string, unknown> | Response)[]): void {
    server.use(
      http.post(ENDPOINT, async ({ request }) => {
        sent.push((await request.json()) as SentRequest);
        const answer = answers.shift();
        if (answer === undefined) throw new Error('unexpected extra call');
        return answer instanceof Response ? answer : HttpResponse.json(answer);
      }),
    );
  }

  beforeAll(() => {
    server.listen({ onUnhandledFrame: 'error' });
  });
  afterEach(() => {
    server.resetHandlers();
    sent.length = 0;
    waits.length = 0;
  });
  afterAll(() => {
    server.close();
  });

  it('asks for a page of cities with the key in the body, and reads the total', async () => {
    answerWith(CITIES);
    const page = await provider.listCities(3);
    expect(sent).toEqual([
      {
        apiKey: API_KEY,
        modelName: 'Address',
        calledMethod: 'getCities',
        methodProperties: { Page: '3', Limit: String(CITY_PAGE_SIZE) },
      },
    ]);
    expect(page.total).toBe(11_250);
    expect(page.skipped).toBe(0);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toEqual({
      providerRef: expect.any(String) as string,
      name: expect.any(String) as string,
      region: expect.any(String) as string,
    });
  });

  it('asks for a page of points and reads them through the offered rule', async () => {
    answerWith(WAREHOUSES);
    const page = await provider.listPoints(1);
    expect(sent[0]).toMatchObject({
      calledMethod: 'getWarehouses',
      methodProperties: { Page: '1', Limit: String(POINT_PAGE_SIZE) },
    });
    expect(page.total).toBe(55_737);
    expect(page.items.map((point) => [point.kind, point.offered])).toEqual([
      ['branch', true],
      ['locker', true],
      ['locker', false],
      ['branch', true],
    ]);
  });

  it('skips and counts a row it cannot read, keeping the rest', async () => {
    const data = WAREHOUSES.data as Record<string, unknown>[];
    answerWith({ ...WAREHOUSES, data: [{ ...data[0], Ref: '' }, ...data.slice(1)] });
    const page = await provider.listPoints(1);
    expect(page.items).toHaveLength(data.length - 1);
    expect(page.skipped).toBe(1);
    expect(page.skippedRefs).toEqual([]);
  });

  it('names a row it cannot read, where it can (#581)', async () => {
    const data = WAREHOUSES.data as Record<string, unknown>[];
    answerWith({ ...WAREHOUSES, data: [{ ...data[0], Description: ' ' }, null] });
    expect(await provider.listPoints(1)).toMatchObject({
      items: [],
      skipped: 2,
      skippedRefs: [data[0]?.Ref],
    });
  });

  it('does not take a page without a total for the whole directory (#470 S11)', async () => {
    answerWith({ ...CITIES, info: [] });
    await expect(provider.listCities(1)).rejects.toMatchObject({ retryable: true });
  });

  it('waits as told and tries again when rate-limited (HTTP 200, code 20000401501)', async () => {
    answerWith(RATE_LIMITED, RATE_LIMITED, CITIES);
    const page = await provider.listCities(1);
    expect(page.items).toHaveLength(2);
    // The fixture says "Try again after 0.5 seconds".
    expect(waits).toEqual([500, 500]);
    expect(sent).toHaveLength(3);
  });

  it('gives up after its retries with a retryable error', async () => {
    answerWith(...Array.from({ length: 6 }, () => RATE_LIMITED));
    const error = await provider.listCities(1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ShippingProviderError);
    expect(error).toMatchObject({ retryable: true, carrier: 'nova_poshta' });
    expect(sent).toHaveLength(6);
  });

  it('reports a refusal by its codes, not retryable, without the key', async () => {
    answerWith(LIMIT_ERROR);
    const error = await provider.listCities(1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ShippingProviderError);
    expect(error).toMatchObject({ retryable: false });
    expect((error as Error).message).toBe('Nova Poshta refused Address.getCities: 20000200816');
    expect((error as Error).message).not.toContain(API_KEY);
  });

  it('stops waiting out rate limiting once the call would pass its time limit', async () => {
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      // Each answer takes 40% of the limit: the third request is the last to start in time.
      server.use(
        http.post(ENDPOINT, async ({ request }) => {
          sent.push((await request.json()) as SentRequest);
          clock += CARRIER_CALL_LIMIT_MS * 0.4;
          return HttpResponse.json(RATE_LIMITED);
        }),
      );
      const slow = new NovaPoshtaProvider({
        baseUrl: BASE_URL,
        apiKey: API_KEY,
        wait: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
      });
      await expect(slow.listCities(1)).rejects.toMatchObject({ retryable: true });
      expect(sent).toHaveLength(3);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    [500, true, true],
    [502, true, true],
    [503, true, false],
    [429, true, false],
    [403, false, false],
  ])('treats HTTP %i as retryable: %s, outcome unknown: %s', async (status, retryable, unknown) => {
    answerWith(new HttpResponse('oops', { status }));
    await expect(provider.listPoints(1)).rejects.toMatchObject({
      retryable,
      outcomeUnknown: unknown,
    });
  });

  it('treats an answer that is not the envelope as retryable, outcome unknown', async () => {
    answerWith(new HttpResponse('<html>maintenance</html>', { status: 200 }));
    await expect(provider.listPoints(1)).rejects.toMatchObject({
      retryable: true,
      outcomeUnknown: true,
    });
  });

  it('treats no answer at all as retryable, outcome unknown', async () => {
    server.use(http.post(ENDPOINT, () => HttpResponse.error()));
    await expect(provider.listPoints(1)).rejects.toMatchObject({
      retryable: true,
      outcomeUnknown: true,
    });
  });

  it('stops waiting for an answer that never comes (TS9 of #470)', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(20));
    try {
      server.use(http.post(ENDPOINT, () => new Promise<never>(() => undefined)));
      await expect(provider.listPoints(1)).rejects.toMatchObject({
        retryable: true,
        outcomeUnknown: true,
      });
      expect(limit.mock.calls[0]?.[0]).toBeLessThanOrEqual(CARRIER_CALL_LIMIT_MS);
    } finally {
      limit.mockRestore();
    }
  });

  it('knows a refused connection never reached Nova Poshta', async () => {
    const baseUrl = `http://127.0.0.1:${String(await closedPort())}`;
    const offline = new NovaPoshtaProvider({ baseUrl, apiKey: API_KEY });
    server.use(http.post(`${baseUrl}/v2.0/json/`, () => passthrough()));
    await expect(offline.listPoints(1)).rejects.toMatchObject({
      retryable: true,
      outcomeUnknown: false,
    });
  });
});

describe('NovaPoshtaProvider waybills (fake Nova Poshta, #249)', () => {
  const server = setupServer();
  const sent: SentRequest[] = [];
  const provider = new NovaPoshtaProvider({ baseUrl: BASE_URL, apiKey: API_KEY, sender: SENDER });

  function answerWith(...answers: Record<string, unknown>[]): void {
    server.use(
      http.post(ENDPOINT, async ({ request }) => {
        sent.push((await request.json()) as SentRequest);
        const answer = answers.shift();
        if (answer === undefined) throw new Error('unexpected extra call');
        return HttpResponse.json(answer);
      }),
    );
  }

  const waybill: NewWaybill = {
    recipient: { recipientRef: 'recipient-ref', contactRef: 'contact-ref' },
    recipientPhone: '+380501234567',
    cityRef: 'city-ref',
    pointRef: 'point-ref',
    toLocker: false,
    description: 'Замовлення №100001',
    declaredValue: 125_050,
    codAmount: null,
    weightGrams: 1_500,
    lengthCm: 30,
    widthCm: 20,
    heightCm: 10,
    sendDate: new Date('2026-12-16T22:30:00Z'),
  };

  beforeAll(() => {
    server.listen({ onUnhandledFrame: 'error' });
  });
  afterEach(() => {
    server.resetHandlers();
    sent.length = 0;
  });
  afterAll(() => {
    server.close();
  });

  it('registers a private-person recipient and reads the refs as Nova Poshta answers them', async () => {
    answerWith(RECIPIENT);
    const recipient = await provider.createRecipient({
      lastName: 'Коваль',
      firstName: 'Олена',
      paternalName: null,
      phone: '+380501234567',
    });
    expect(sent[0]).toEqual({
      apiKey: API_KEY,
      modelName: 'CounterpartyGeneral',
      calledMethod: 'save',
      methodProperties: {
        LastName: 'Коваль',
        FirstName: 'Олена',
        MiddleName: '',
        Phone: '380501234567',
        CounterpartyType: 'PrivatePerson',
        CounterpartyProperty: 'Recipient',
      },
    });
    expect(recipient).toEqual({
      recipientRef: '11111111-1111-1111-1111-111111111111',
      contactRef: '22222222-2222-2222-2222-222222222222',
    });
  });

  it('creates a branch waybill by references, recipient paying cash', async () => {
    answerWith(WAYBILL);
    const created = await provider.createWaybill(waybill);
    expect(sent[0]?.modelName).toBe('InternetDocumentGeneral');
    expect(sent[0]?.methodProperties).toEqual({
      PayerType: 'Recipient',
      PaymentMethod: 'Cash',
      DateTime: '17.12.2026',
      CargoType: 'Parcel',
      Weight: '1.5',
      ServiceType: 'WarehouseWarehouse',
      SeatsAmount: '1',
      Description: 'Замовлення №100001',
      Cost: '1251',
      CitySender: 'sender-city-ref',
      Sender: 'sender-ref',
      SenderAddress: 'sender-branch-ref',
      ContactSender: 'sender-contact-ref',
      SendersPhone: '380671112233',
      CityRecipient: 'city-ref',
      Recipient: 'recipient-ref',
      RecipientAddress: 'point-ref',
      ContactRecipient: 'contact-ref',
      RecipientsPhone: '380501234567',
      VolumeGeneral: '0.006',
    });
    expect(created).toEqual({
      ref: '33333333-3333-3333-3333-333333333333',
      number: '20600000002545',
      deliveryCost: 4_500,
      estimatedDeliveryDate: '2026-12-18',
    });
  });

  it('sends a locker parcel as a seat with its size, and payment control for COD', async () => {
    answerWith(WAYBILL);
    await provider.createWaybill({ ...waybill, toLocker: true, codAmount: 125_050 });
    const properties = sent[0]?.methodProperties ?? {};
    expect(properties).not.toHaveProperty('VolumeGeneral');
    expect(properties.OptionsSeat).toEqual([
      {
        volumetricVolume: '0.006',
        volumetricWidth: '20',
        volumetricLength: '30',
        volumetricHeight: '10',
        weight: '1.5',
      },
    ]);
    expect(properties.AfterpaymentOnGoodsCost).toBe('1250.50');
  });

  it("carries Nova Poshta's codes on a refusal", async () => {
    answerWith({
      ...LIMIT_ERROR,
      errors: ['RecipientsPhone invalid format'],
      errorCodes: ['20000300434'],
    });
    await expect(provider.createWaybill(waybill)).rejects.toMatchObject({
      retryable: false,
      codes: ['20000300434'],
    });
  });

  it('deletes a waybill by its ref (#251)', async () => {
    answerWith({ ...WAYBILL, data: [{ Ref: 'waybill-ref' }] });
    await provider.deleteWaybill('waybill-ref');
    expect(sent[0]).toMatchObject({
      modelName: 'InternetDocumentGeneral',
      calledMethod: 'delete',
      methodProperties: { DocumentRefs: 'waybill-ref' },
    });
  });

  it('treats "Document already deleted" as done, other refusals as refusals', async () => {
    answerWith({ ...LIMIT_ERROR, errorCodes: ['20002102170'] });
    await expect(provider.deleteWaybill('waybill-ref')).resolves.toBeUndefined();
    answerWith({ ...LIMIT_ERROR, errorCodes: ['30001302604'] });
    await expect(provider.deleteWaybill('waybill-ref')).rejects.toMatchObject({
      retryable: false,
      codes: ['30001302604'],
    });
  });

  it('tracks waybills with the sender phone, reading only status and the basis waybill (#253)', async () => {
    answerWith({
      ...WAYBILL,
      data: [
        {
          Number: '20600000002545',
          StatusCode: '103',
          Status: 'Відмова від отримання',
          LastCreatedOnTheBasisNumber: '20600000009999',
          RecipientFullName: 'Коваль Олена',
          PhoneRecipient: '380501234567',
        },
        {
          Number: 20600000002546,
          StatusCode: 7,
          Status: 'Прибув на відділення',
          LastCreatedOnTheBasisNumber: '',
        },
        { broken: true },
      ],
    });
    const parcels = await provider.track(['20600000002545', '20600000002546']);
    expect(sent[0]).toMatchObject({
      modelName: 'TrackingDocumentGeneral',
      calledMethod: 'getStatusDocuments',
      methodProperties: {
        Documents: [
          { DocumentNumber: '20600000002545', Phone: '380671112233' },
          { DocumentNumber: '20600000002546', Phone: '380671112233' },
        ],
      },
    });
    expect(parcels).toEqual([
      {
        number: '20600000002545',
        statusCode: '103',
        status: 'Відмова від отримання',
        basisNumber: '20600000009999',
      },
      {
        number: '20600000002546',
        statusCode: '7',
        status: 'Прибув на відділення',
        basisNumber: null,
      },
    ]);
  });

  it('asks about at most 100 waybills at once, and none for an empty list', async () => {
    await expect(provider.track([])).resolves.toEqual([]);
    await expect(provider.track(Array.from({ length: 101 }, (_, i) => String(i)))).rejects.toThrow(
      /At most 100/,
    );
    expect(sent).toEqual([]);
  });

  it('refuses without a sender, before calling Nova Poshta', async () => {
    const noSender = new NovaPoshtaProvider({ baseUrl: BASE_URL, apiKey: API_KEY });
    expect(noSender.canCreateWaybills).toBe(false);
    await expect(noSender.createWaybill(waybill)).rejects.toThrow(/no Nova Poshta sender/);
    expect(sent).toEqual([]);
  });
});

describe('waybill values', () => {
  it('writes grams as kilograms', () => {
    expect(kilograms(500)).toBe('0.5');
    expect(kilograms(20_000)).toBe('20');
  });

  it("writes the volume in m³, never under Nova Poshta's minimum", () => {
    expect(cubicMetres(30, 20, 10)).toBe('0.006');
    expect(cubicMetres(1, 1, 1)).toBe('0.0004');
  });

  it('writes kopiykas as exact hryvnias', () => {
    expect(hryvnias(100_500)).toBe('1005');
    expect(hryvnias(100_550)).toBe('1005.50');
    expect(hryvnias(100_505)).toBe('1005.05');
  });

  it("dates the waybill by Kyiv's calendar", () => {
    expect(kyivDate(new Date('2026-12-16T21:59:00Z'))).toBe('16.12.2026');
    expect(kyivDate(new Date('2026-12-16T22:00:00Z'))).toBe('17.12.2026');
  });
});

describe('rateLimitWaitMs', () => {
  it('reads "Try again after N seconds", rounding up to whole milliseconds', () => {
    expect(rateLimitWaitMs(['Try again after 0.5 seconds'])).toBe(500);
    expect(rateLimitWaitMs(['Try again after 2 seconds'])).toBe(2_000);
  });

  it('caps the wait and falls back to a second', () => {
    expect(rateLimitWaitMs(['Try again after 600 seconds'])).toBe(10_000);
    expect(rateLimitWaitMs([])).toBe(1_000);
    expect(rateLimitWaitMs({ totalCount: 3 })).toBe(1_000);
  });
});

describe('NovaPoshtaProvider printing (#440)', () => {
  const server = setupServer();
  const PRINT_URL = 'https://print.novaposhta.test';
  const provider = new NovaPoshtaProvider({
    baseUrl: BASE_URL,
    printUrl: PRINT_URL,
    apiKey: API_KEY,
  });
  const ONE = '20600000002260';
  const TWO = '20600000002310';
  const PDF = Buffer.from('%PDF-1.4 a label');
  const asked: string[] = [];

  function answer(respond: () => Response): void {
    server.use(
      http.get(`${PRINT_URL}/*`, ({ request }) => {
        asked.push(new URL(request.url).pathname);
        return respond();
      }),
    );
  }

  beforeAll(() => {
    server.listen({ onUnhandledFrame: 'error' });
  });
  afterEach(() => {
    server.resetHandlers();
    asked.length = 0;
  });
  afterAll(() => {
    server.close();
  });

  // Word for word as in docs/vendor/nova-poshta/api.md, "Printing".
  it.each([
    ['labels_a4', [ONE], `/orders/printMarking85x85/orders[]/${ONE}/type/pdf8/apiKey/${API_KEY}`],
    [
      'labels_a4',
      [ONE, TWO],
      `/orders/printMarking85x85/orders/${ONE},${TWO}/type/pdf8/apiKey/${API_KEY}`,
    ],
    [
      'labels_100x100',
      [ONE],
      `/orders/printMarking100x100/orders[]/${ONE}/type/pdf/apiKey/${API_KEY}/zebra`,
    ],
    [
      'labels_100x100',
      [ONE, TWO],
      `/orders/printMarking100x100/orders/${ONE},${TWO}/type/pdf/zebra/zebra/apiKey/${API_KEY}`,
    ],
    ['waybills', [ONE], `/orders/printDocument/orders[]/${ONE}/type/pdf/apiKey/${API_KEY}`],
    [
      'waybills',
      [ONE, TWO],
      `/orders/printDocument/orders[]/${ONE}/orders[]/${TWO}/type/pdf/apiKey/${API_KEY}`,
    ],
  ] as const)('asks for %s of %j at the documented address', async (format, numbers, path) => {
    answer(() => new HttpResponse(PDF, { headers: { 'content-type': 'application/pdf' } }));
    expect(await provider.printWaybills(numbers, format)).toEqual(PDF);
    expect(asked).toEqual([path]);
  });

  it.each([
    ['a page instead of a file', () => HttpResponse.html('<p>Not found</p>'), false],
    ['a sign-in page elsewhere', () => HttpResponse.redirect(`${PRINT_URL}/login`), false],
    ['an unknown address', () => new HttpResponse(null, { status: 404 }), false],
    ['a broken server', () => new HttpResponse(null, { status: 502 }), true],
    ['no answer', () => HttpResponse.error(), true],
  ])('refuses %s, and never says the key', async (_name, respond, retryable) => {
    answer(respond);
    const error: unknown = await provider
      .printWaybills([ONE], 'labels_a4')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShippingProviderError);
    expect(error).toMatchObject({ retryable });
    // The key is in the address, which `fetch` errors may quote.
    expect(inspect(error, { depth: 10 })).not.toContain(API_KEY);
    expect(asked).toHaveLength(1);
  });

  it('sends nothing for what is not a waybill number', async () => {
    await expect(provider.printWaybills(['1/../../x'], 'labels_a4')).rejects.toThrow('digits');
    await expect(provider.printWaybills([], 'labels_a4')).rejects.toThrow('digits');
  });
});
