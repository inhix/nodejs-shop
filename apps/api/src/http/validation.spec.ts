import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { decodeCursor, encodeCursor } from './cursor.js';
import { ProblemException } from './problem-details.filter.js';
import {
  toFieldErrors,
  toPointer,
  ValidationProblemException,
  ZodValidationPipe,
} from './validation.js';

/** `expect.any(String)` is typed `any`; this keeps the matcher typed inside objects. */
const ANY_TEXT = expect.any(String) as string;

function zodErrorOf(schema: z.ZodType, value: unknown): z.ZodError {
  const result = schema.safeParse(value);
  if (result.success) throw new Error('Expected the value to be invalid');
  return result.error;
}

describe('toPointer', () => {
  it('builds an RFC 6901 JSON Pointer, escaping ~ and /', () => {
    expect(toPointer([])).toBe('');
    expect(toPointer(['items', 0, 'quantity'])).toBe('/items/0/quantity');
    expect(toPointer(['a/b', 'c~d'])).toBe('/a~1b/c~0d');
  });
});

describe('toFieldErrors', () => {
  const schema = z.strictObject({
    name: z.string().min(1),
    items: z.array(z.strictObject({ quantity: z.int().min(1) })),
  });

  it('reports every invalid field with its pointer and Zod issue code', () => {
    const error = zodErrorOf(schema, { name: '', items: [{ quantity: 0 }, { quantity: 'x' }] });
    expect(toFieldErrors(error, 'body')).toEqual([
      { in: 'body', pointer: '/name', code: 'too_small', detail: ANY_TEXT },
      { in: 'body', pointer: '/items/0/quantity', code: 'too_small', detail: ANY_TEXT },
      {
        in: 'body',
        pointer: '/items/1/quantity',
        code: 'invalid_type',
        detail: ANY_TEXT,
      },
    ]);
  });

  it('reports each unknown field separately, also when nested', () => {
    const error = zodErrorOf(schema, {
      name: 'a',
      items: [{ quantity: 1, price: 1 }],
      role: 'admin',
    });
    expect(toFieldErrors(error, 'body')).toEqual([
      {
        in: 'body',
        pointer: '/items/0/price',
        code: 'unrecognized_keys',
        detail: 'Unknown field "price"',
      },
      { in: 'body', pointer: '/role', code: 'unrecognized_keys', detail: 'Unknown field "role"' },
    ]);
  });
});

describe('ZodValidationPipe', () => {
  it('returns the parsed value, with conversions and defaults applied', () => {
    const pipe = new ZodValidationPipe(
      z.strictObject({ limit: z.coerce.number().default(20) }),
      'query',
    );
    expect(pipe.transform({ limit: '5' })).toEqual({ limit: 5 });
    expect(pipe.transform({})).toEqual({ limit: 20 });
  });

  it('throws a 400 validation problem naming the request part', () => {
    const pipe = new ZodValidationPipe(z.strictObject({ id: z.uuid() }), 'params');
    expect(() => pipe.transform({ id: '1' })).toThrow(ValidationProblemException);
    try {
      pipe.transform({ id: '1' });
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemException);
      const problem = error as ProblemException;
      expect(problem.getStatus()).toBe(400);
      expect(problem.code).toBe('validation_error');
      expect(problem.extensions).toEqual({
        errors: [{ in: 'params', pointer: '/id', code: 'invalid_format', detail: ANY_TEXT }],
      });
    }
  });
});

describe('a NUL character (#425 N6)', () => {
  const NUL = '\u0000';
  const anything = z.unknown();

  function errorsOf(value: unknown): unknown {
    try {
      new ZodValidationPipe(anything, 'body').transform(value);
    } catch (error) {
      if (error instanceof ValidationProblemException) return error.extensions.errors;
      throw error;
    }
    return undefined;
  }

  it.each([
    ['a text', { q: `a${NUL}b` }, '/q'],
    ['a list', { color: ['blue', NUL] }, '/color/1'],
    ['a nested object', { name: { uk: `Льон${NUL}` } }, '/name/uk'],
    ['a key', { attributes: { [`a${NUL}`]: 'x' } }, `/attributes/a${NUL}`],
    ['the whole value', NUL, ''],
  ])('is refused in %s, before the schema', (_where, value, pointer) => {
    expect(errorsOf(value)).toEqual([
      { in: 'body', pointer, code: 'nul_character', detail: ANY_TEXT },
    ]);
  });

  it('names only the first, so a body full of them is not answered with as many errors', () => {
    expect(errorsOf(Array.from({ length: 1000 }, () => NUL))).toHaveLength(1);
  });

  it('leaves everything else to the schema, however deep it is nested', () => {
    const deep: unknown = JSON.parse(`${'['.repeat(200_000)}${']'.repeat(200_000)}`);
    expect(errorsOf(deep)).toBeUndefined();
    expect(errorsOf({ text: 'рядок\nдва\t', none: null, count: 0 })).toBeUndefined();
  });

  it.each([
    ['a text', { name: { uk: 'Льон \ud83d' } }, '/name/uk'],
    ['a key', { attributes: { '\ude00': 'x' } }, '/attributes/\ude00'],
  ])(
    'half of an emoji is refused in %s too, a whole one is not (#581)',
    (_where, value, pointer) => {
      expect(errorsOf(value)).toEqual([
        { in: 'body', pointer, code: 'broken_character', detail: ANY_TEXT },
      ]);
      expect(errorsOf({ name: 'Льон 😀' })).toBeUndefined();
    },
  );

  it('passes a signed webhook through', () => {
    const pipe = new ZodValidationPipe(anything, 'body', { allowUnstorable: true });
    expect(pipe.transform({ comment: NUL })).toEqual({ comment: NUL });
  });
});

describe('cursors', () => {
  const keys = z.strictObject({ price: z.int(), id: z.uuid(), number: z.string().optional() });
  const last = { price: 12_500, id: '0190a8e2-8f4c-7cc0-9d3e-5a1b2c3d4e5f' };

  it('round-trip as base64url', () => {
    const cursor = encodeCursor(last);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor, keys)).toEqual(last);
  });

  it.each([
    ['not base64 JSON', 'bm90IGpzb24'],
    ['wrong shape', encodeCursor({ price: 'cheap' })],
    ['extra keys', encodeCursor({ ...last, admin: true })],
    ['a NUL in a text', encodeCursor({ ...last, number: '1\u0000' })],
  ])('reject %s with a validation problem at /cursor', (_name, cursor) => {
    let thrown: unknown;
    try {
      decodeCursor(cursor, keys);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationProblemException);
    expect((thrown as ValidationProblemException).extensions).toEqual({
      errors: [
        { in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid cursor' },
      ],
    });
  });
});
