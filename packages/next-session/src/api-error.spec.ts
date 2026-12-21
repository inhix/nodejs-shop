import { createApiClient } from '@shop/api-client';
import { describe, expect, it } from 'vitest';

import { pointerToPath, retryAfterMinutes, toApiError } from './api-error.js';

const base = { type: 'about:blank', title: 'Conflict', instance: '/store/checkout' };

describe('toApiError', () => {
  it('keeps status, code and requestId of Problem Details', () => {
    const body = { ...base, status: 409, code: 'price_changed', requestId: 'req-1', total: 100 };

    expect(toApiError(body, new Response(null, { status: 409 }))).toEqual({
      status: 409,
      code: 'price_changed',
      requestId: 'req-1',
    });
  });

  it('turns validation error pointers into form paths', () => {
    const body = {
      ...base,
      title: 'Bad Request',
      status: 400,
      code: 'validation_error',
      errors: [
        { in: 'body', pointer: '/variants/0/price/amount', code: 'too_small', detail: '...' },
        { in: 'body', pointer: '/phone', code: 'invalid_phone', detail: '...' },
        { in: 'query', pointer: '', code: 'unrecognized_keys', detail: '...' },
      ],
    };

    expect(toApiError(body, new Response(null, { status: 400 }))).toEqual({
      status: 400,
      code: 'validation_error',
      fieldErrors: [
        { in: 'body', path: 'variants.0.price.amount', code: 'too_small' },
        { in: 'body', path: 'phone', code: 'invalid_phone' },
        { in: 'query', path: 'root', code: 'unrecognized_keys' },
      ],
    });
  });

  it('gives a body that is not Problem Details a generic code, through the real client', async () => {
    const client = createApiClient({
      baseUrl: 'http://api.test',
      fetch: () =>
        Promise.resolve(
          new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          }),
        ),
    });

    const { error, response } = await client.GET('/health/ready');

    expect(toApiError(error, response)).toEqual({ status: 502, code: 'unknown_error' });
  });

  it('gives JSON of another shape a generic code, never a guess', () => {
    const response = new Response(null, { status: 400 });

    expect(toApiError({ code: 'validation_error' }, response)).toEqual({
      status: 400,
      code: 'unknown_error',
    });
  });

  it('maps a network error (no response) to unavailable', async () => {
    const client = createApiClient({
      baseUrl: 'http://api.test',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });

    const thrown: unknown = await client.GET('/health/ready').catch((e: unknown) => e);

    expect(toApiError(thrown)).toEqual({ status: null, code: 'unavailable' });
  });
});

describe('pointerToPath', () => {
  it('unescapes RFC 6901 tokens', () => {
    expect(pointerToPath('/name/a~1b/c~0d')).toBe('name.a/b.c~d');
  });
});

describe('retryAfterMinutes', () => {
  const after = (value?: string) =>
    retryAfterMinutes(
      new Response(null, {
        status: 429,
        headers: value === undefined ? {} : { 'retry-after': value },
      }),
    );

  it('rounds Retry-After seconds up to whole minutes, 1 when absent or unusable', () => {
    expect(after('61')).toBe(2);
    expect(after('30')).toBe(1);
    expect(after()).toBe(1);
    expect(after('soon')).toBe(1);
  });
});
