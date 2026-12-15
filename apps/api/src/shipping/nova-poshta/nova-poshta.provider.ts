import { setTimeout as sleep } from 'node:timers/promises';

import { z } from 'zod';

import type {
  DirectoryCity,
  DirectoryPage,
  DirectoryPoint,
  ShippingProvider,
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
 * and errors carry Nova Poshta's codes only.
 */

/** A directory page is large; past this a call counts as failed. */
const TIMEOUT_MS = 30_000;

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

/** `info` is `{ totalCount }` on paged lists and a list of strings on errors. */
const totalSchema = z.object({ totalCount: z.coerce.number().int().nonnegative() });
const infoLinesSchema = z.array(z.string());

export interface NovaPoshtaOptions {
  readonly baseUrl: string;
  /** Sent in every request body; never logged. */
  readonly apiKey: string;
  /** Tests replace the wait after rate limiting. */
  readonly wait?: (ms: number) => Promise<unknown>;
}

export class NovaPoshtaProvider implements ShippingProvider {
  readonly carrier = 'nova_poshta' as const;

  private readonly wait: (ms: number) => Promise<unknown>;

  constructor(private readonly options: NovaPoshtaOptions) {
    this.wait = options.wait ?? sleep;
  }

  async listCities(page: number): Promise<DirectoryPage<DirectoryCity>> {
    const answer = await this.call('Address', 'getCities', {
      Page: String(page),
      Limit: String(CITY_PAGE_SIZE),
    });
    return readPage(answer, (row) => {
      const city = novaPoshtaCitySchema.safeParse(row);
      return city.success ? toDirectoryCity(city.data) : undefined;
    });
  }

  async listPoints(page: number): Promise<DirectoryPage<DirectoryPoint>> {
    const answer = await this.call('Address', 'getWarehouses', {
      Page: String(page),
      Limit: String(POINT_PAGE_SIZE),
    });
    return readPage(answer, (row) => {
      const point = novaPoshtaPointSchema.safeParse(row);
      return point.success ? toDirectoryPoint(point.data) : undefined;
    });
  }

  /** One API call; retries rate limiting after the wait Nova Poshta names. */
  private async call(
    modelName: string,
    calledMethod: string,
    methodProperties: Record<string, string>,
  ): Promise<Answer> {
    const method = `${modelName}.${calledMethod}`;
    for (let attempt = 0; ; attempt += 1) {
      const answer = await this.post(method, { modelName, calledMethod, methodProperties });
      if (answer.success) return answer;
      if (answer.errorCodes.includes(RATE_LIMITED) && attempt < RATE_LIMIT_RETRIES) {
        await this.wait(rateLimitWaitMs(answer.info));
        continue;
      }
      const codes = answer.errorCodes.join(', ') || 'no code';
      throw new ShippingProviderError('nova_poshta', `Nova Poshta refused ${method}: ${codes}`, {
        // Still rate-limited after every retry: the same call may work later.
        retryable: answer.errorCodes.includes(RATE_LIMITED),
      });
    }
  }

  private async post(method: string, request: Record<string, unknown>): Promise<Answer> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.options.baseUrl}/v2.0/json/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: this.options.apiKey, ...request }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      throw new ShippingProviderError('nova_poshta', `Nova Poshta did not answer ${method}`, {
        cause: error,
        retryable: true,
      });
    }
    if (!response.ok) {
      throw new ShippingProviderError(
        'nova_poshta',
        `Nova Poshta answered ${method} with HTTP ${String(response.status)}`,
        { retryable: response.status >= 500 || response.status === 429 },
      );
    }
    const answer = envelopeSchema.safeParse(safeJson(text));
    if (!answer.success) {
      throw new ShippingProviderError(
        'nova_poshta',
        `Nova Poshta answered ${method} with nonsense`,
        {
          retryable: true,
        },
      );
    }
    return answer.data;
  }
}

type Answer = z.infer<typeof envelopeSchema>;

function readPage<T>(answer: Answer, read: (row: unknown) => T | undefined): DirectoryPage<T> {
  const items: T[] = [];
  for (const row of answer.data) {
    const item = read(row);
    if (item !== undefined) items.push(item);
  }
  const total = totalSchema.safeParse(answer.info).data?.totalCount ?? items.length;
  return { items, total, skipped: answer.data.length - items.length };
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
