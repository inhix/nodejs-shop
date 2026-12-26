import { Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';

import { runWithTrace } from '../platform/trace-context.js';

/**
 * Makes the request's ID the current trace while the handler runs, so an outbox event the handler
 * writes records which request caused it (ADR 0018, amendment). Registered first, so it wraps
 * every other interceptor. A `traceparent` header is ignored: any client can send one (#625).
 */
@Injectable()
export class TraceContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    // The handler runs when the stream is subscribed to, so subscribe inside the context: the
    // handler and everything it awaits see it.
    return new Observable((subscriber) =>
      runWithTrace({ requestId: request.id }, () => next.handle().subscribe(subscriber)),
    );
  }
}
