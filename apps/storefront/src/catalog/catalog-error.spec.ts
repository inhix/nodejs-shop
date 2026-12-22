import { toApiError } from '@shop/next-session/api-error';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { catalogErrorKey } from './catalog-error';

function response(status: number): Response {
  return new Response(null, { status });
}

describe('catalogErrorKey', () => {
  it('maps an unreachable API to unavailable', () => {
    expect(catalogErrorKey(toApiError(new TypeError('fetch failed')))).toBe('unavailable');
  });

  it('maps rate limiting', () => {
    const problem = {
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      code: 'rate_limited',
      instance: '/store/products',
    };
    expect(catalogErrorKey(toApiError(problem, response(429)))).toBe('rateLimited');
  });

  it('maps a rejected cursor to invalidCursor', () => {
    const problem = {
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      code: 'validation_error',
      instance: '/store/products',
      errors: [{ in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid' }],
    };
    expect(catalogErrorKey(toApiError(problem, response(400)))).toBe('invalidCursor');
  });

  it.each([
    [
      'a server error',
      { type: 'about:blank', title: 'Error', status: 500, code: 'internal', instance: '/' },
      500,
    ],
    ['a body that is not Problem Details', '<html>Bad gateway</html>', 502],
  ])('falls back to the generic message for %s', (_, body, status) => {
    expect(catalogErrorKey(toApiError(body, response(status)))).toBe('generic');
  });

  it('has a message for every key', () => {
    for (const key of ['unavailable', 'rateLimited', 'invalidCursor', 'generic'] as const) {
      expect(messages.Catalog.errors[key]).toBeTruthy();
    }
  });
});
