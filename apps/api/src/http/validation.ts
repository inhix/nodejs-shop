import { Body, HttpStatus, Param, Query } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { VALIDATION_ERROR_CODE } from '@shop/contracts';
import type { FieldError, RequestLocation } from '@shop/contracts';
import type { z } from 'zod';

import { ProblemException } from './problem-details.filter.js';

/** RFC 6901 JSON Pointer: `['items', 0, 'a/b']` -> `/items/0/a~1b`; `[]` -> `""`. */
export function toPointer(path: readonly PropertyKey[]): string {
  return path
    .map((segment) => `/${String(segment).replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');
}

/** One field error per Zod issue, and one per unknown key so each field can be shown. */
export function toFieldErrors(error: z.ZodError, location: RequestLocation): FieldError[] {
  return error.issues.flatMap((issue): FieldError[] =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => ({
          in: location,
          pointer: toPointer([...issue.path, key]),
          code: issue.code,
          detail: `Unknown field "${key}"`,
        }))
      : [{ in: location, pointer: toPointer(issue.path), code: issue.code, detail: issue.message }],
  );
}

/** 400 `validation_error` with the invalid fields in `errors` (ValidationProblem contract). */
export class ValidationProblemException extends ProblemException {
  constructor(errors: readonly FieldError[]) {
    super(HttpStatus.BAD_REQUEST, {
      code: VALIDATION_ERROR_CODE,
      detail: 'The request has invalid fields; see errors.',
      extensions: { errors },
    });
  }
}

interface InputNode {
  readonly value: unknown;
  readonly key?: string;
  readonly parent?: InputNode;
}

/**
 * Where the first NUL character is, in a text or a key; `undefined` without one. A loop and not
 * recursion, with the path built only for a hit: a body may be nested thousands of levels deep.
 */
export function findNul(input: unknown): string[] | undefined {
  const nodes: InputNode[] = [{ value: input }];
  // The list grows while it is read: an array's iterator also visits what is added.
  for (const node of nodes) {
    const { value, key } = node;
    if (key?.includes('\0') === true || (typeof value === 'string' && value.includes('\0'))) {
      const path: string[] = [];
      for (let at: InputNode | undefined = node; at?.key !== undefined; at = at.parent) {
        path.push(at.key);
      }
      return path.reverse();
    }
    if (typeof value === 'object' && value !== null) {
      for (const [name, child] of Object.entries(value)) {
        nodes.push({ value: child, key: name, parent: node });
      }
    }
  }
  return undefined;
}

/**
 * Every body, query and path argument goes through here (test/route-markers.spec.ts), so this is
 * where a NUL is refused: Postgres stores none in a text or `jsonb`, and each schema would have
 * to remember it (#425 N6, #470 S15).
 */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(
    private readonly schema: T,
    private readonly location: RequestLocation,
    private readonly options: { readonly allowNul?: boolean } = {},
  ) {}

  transform(value: unknown): z.output<T> {
    const nul = this.options.allowNul === true ? undefined : findNul(value);
    if (nul !== undefined) {
      throw new ValidationProblemException([
        {
          in: this.location,
          pointer: toPointer(nul),
          code: 'nul_character',
          detail: 'Must not contain a NUL character.',
        },
      ]);
    }
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ValidationProblemException(toFieldErrors(result.error, this.location));
    }
    return result.data;
  }
}

// Request schemas come from @shop/contracts and use `z.strictObject`, so unknown fields are
// rejected. The handler's parameter type must be the schema's output type; Nest cannot check it.

/** Validates and parses the JSON body. */
export function ValidBody(schema: z.ZodType): ParameterDecorator {
  return Body(new ZodValidationPipe(schema, 'body'));
}

/**
 * The body of a provider's signed webhook. A NUL is let through: the handler checks the signature
 * first, and refusing a signed update for a field we do not even read could lose a payment
 * (ADR 0019, #181 G8).
 */
export function SignedBody(schema: z.ZodType): ParameterDecorator {
  return Body(new ZodValidationPipe(schema, 'body', { allowNul: true }));
}

/** Validates and parses the query string; query schemas convert strings (`z.coerce`). */
export function ValidQuery(schema: z.ZodType): ParameterDecorator {
  return Query(new ZodValidationPipe(schema, 'query'));
}

/** Validates and parses the path parameters. */
export function ValidParams(schema: z.ZodType): ParameterDecorator {
  return Param(new ZodValidationPipe(schema, 'params'));
}
