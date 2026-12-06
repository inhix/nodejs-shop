import { describe, expect, it } from 'vitest';

import { idParamsSchema } from './ids.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  paginatedSchema,
  paginationQuerySchema,
} from './pagination.js';
import { problemDetailsSchema } from './problem-details.js';
import { validationProblemSchema } from './validation-problem.js';

describe('pagination query', () => {
  it('defaults the page size and converts query strings to numbers', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: DEFAULT_PAGE_SIZE });
    expect(paginationQuerySchema.parse({ limit: '50', cursor: 'abc_-1' })).toEqual({
      limit: 50,
      cursor: 'abc_-1',
    });
  });

  it.each(['0', String(MAX_PAGE_SIZE + 1), '2.5', 'ten', ''])('rejects limit=%j', (limit) => {
    expect(paginationQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('accepts only base64url cursors', () => {
    expect(paginationQuerySchema.safeParse({ cursor: 'a+b/c=' }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ cursor: 'x'.repeat(513) }).success).toBe(false);
  });

  it('rejects unknown query parameters', () => {
    expect(paginationQuerySchema.safeParse({ page: '2' }).success).toBe(false);
  });
});

describe('paginated response', () => {
  it('drops fields the item schema does not list', () => {
    const page = paginatedSchema(idParamsSchema.strip()).parse({
      items: [{ id: '0190a8e2-8f4c-7cc0-9d3e-5a1b2c3d4e5f', secret: 'x' }],
      nextCursor: null,
    });
    expect(page).toEqual({
      items: [{ id: '0190a8e2-8f4c-7cc0-9d3e-5a1b2c3d4e5f' }],
      nextCursor: null,
    });
  });
});

describe('id params', () => {
  it('accepts a UUID and rejects anything else', () => {
    expect(idParamsSchema.safeParse({ id: '0190a8e2-8f4c-7cc0-9d3e-5a1b2c3d4e5f' }).success).toBe(
      true,
    );
    expect(idParamsSchema.safeParse({ id: '42' }).success).toBe(false);
  });
});

describe('problems', () => {
  const base = { type: 'about:blank', title: 'Bad Request', status: 400, instance: '/x' };

  it('require a snake_case code', () => {
    expect(problemDetailsSchema.safeParse({ ...base, code: 'bad_request' }).success).toBe(true);
    expect(problemDetailsSchema.safeParse(base).success).toBe(false);
    expect(problemDetailsSchema.safeParse({ ...base, code: 'Bad-Request' }).success).toBe(false);
  });

  // The members every client reads, as RFC 9457 and docs/api-conventions.md require (#128).
  it('require type, title and instance, and an error status', () => {
    const problem = { ...base, code: 'bad_request' };
    for (const member of ['type', 'title', 'instance'] as const) {
      const without = Object.fromEntries(Object.entries(problem).filter(([key]) => key !== member));
      expect(problemDetailsSchema.safeParse(without).success, member).toBe(false);
    }
    for (const status of [200, 399, 600]) {
      expect(problemDetailsSchema.safeParse({ ...problem, status }).success, String(status)).toBe(
        false,
      );
    }
  });

  it('a validation problem lists at least one field error', () => {
    const problem = { ...base, code: 'validation_error' };
    const error = { in: 'body', pointer: '/name', code: 'invalid_type', detail: 'Required' };
    expect(validationProblemSchema.safeParse({ ...problem, errors: [error] }).success).toBe(true);
    expect(validationProblemSchema.safeParse({ ...problem, errors: [] }).success).toBe(false);
  });
});
