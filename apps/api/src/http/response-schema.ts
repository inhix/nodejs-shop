import { Injectable, SetMetadata } from '@nestjs/common';
import type {
  CallHandler,
  CustomDecorator,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { map } from 'rxjs';
import type { z } from 'zod';

export const RESPONSE_SCHEMA = 'shop:response-schema';

/**
 * The contract schema of a route's success response. Every route needs one: the response
 * is parsed through it, so fields the contract does not list (e.g. a password hash on a
 * database row) never leave the API. Use `z.object`, which strips unknown keys.
 */
export function ResponseSchema(schema: z.ZodType): CustomDecorator {
  return SetMetadata(RESPONSE_SCHEMA, schema);
}

@Injectable()
export class ResponseSchemaInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const schema = this.reflector.get<z.ZodType | undefined>(RESPONSE_SCHEMA, context.getHandler());
    if (schema === undefined) {
      // Fails closed: a route without a schema answers 500 instead of sending raw data.
      throw new Error(
        `${context.getClass().name}.${context.getHandler().name} has no @ResponseSchema`,
      );
    }
    // A response that breaks its own contract is a server bug: parse() throws -> 500, logged.
    return next.handle().pipe(map((body: unknown) => schema.parse(body)));
  }
}
