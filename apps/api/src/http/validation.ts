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

export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(
    private readonly schema: T,
    private readonly location: RequestLocation,
  ) {}

  transform(value: unknown): z.output<T> {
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

/** Validates and parses the query string; query schemas convert strings (`z.coerce`). */
export function ValidQuery(schema: z.ZodType): ParameterDecorator {
  return Query(new ZodValidationPipe(schema, 'query'));
}

/** Validates and parses the path parameters. */
export function ValidParams(schema: z.ZodType): ParameterDecorator {
  return Param(new ZodValidationPipe(schema, 'params'));
}
