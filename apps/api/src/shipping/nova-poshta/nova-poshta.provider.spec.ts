import { readFileSync } from 'node:fs';

import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ShippingProviderError } from '../shipping-provider.js';
import {
  CITY_PAGE_SIZE,
  NovaPoshtaProvider,
  POINT_PAGE_SIZE,
  rateLimitWaitMs,
} from './nova-poshta.provider.js';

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

interface SentRequest {
  apiKey: string;
  modelName: string;
  calledMethod: string;
  methodProperties: Record<string, string>;
}

describe('NovaPoshtaProvider (fake Nova Poshta)', () => {
  const server = setupServer();
  const sent: SentRequest[] = [];
  const waits: number[] = [];
  const provider = new NovaPoshtaProvider({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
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

  it.each([
    [500, true],
    [503, true],
    [429, true],
    [403, false],
  ])('treats HTTP %i as retryable: %s', async (status, retryable) => {
    answerWith(new HttpResponse('oops', { status }));
    await expect(provider.listPoints(1)).rejects.toMatchObject({ retryable });
  });

  it('treats an answer that is not the envelope as retryable', async () => {
    answerWith(new HttpResponse('<html>maintenance</html>', { status: 200 }));
    await expect(provider.listPoints(1)).rejects.toMatchObject({ retryable: true });
  });

  it('treats no answer at all as retryable', async () => {
    server.use(http.post(ENDPOINT, () => HttpResponse.error()));
    await expect(provider.listPoints(1)).rejects.toMatchObject({ retryable: true });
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
