import { Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';

import { runWithTrace } from '../platform/trace-context.js';
import type { TraceContext } from '../platform/trace-context.js';
import { resolveTraceparent, TRACEPARENT_HEADER } from './request-id.js';

/**
 * Makes the request's ID (and its `traceparent` from a trusted proxy) the current trace while
 * the handler runs, so an outbox event the handler writes records which request caused it
 * (ADR 0018, amendment). Registered first, so it wraps every other interceptor.
 */
@Injectable()
export class TraceContextInterceptor implements NestInterceptor {
  constructor(private readonly fromProxy: (peer: string | undefined) => boolean) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const traceparent = resolveTraceparent(
      request.headers[TRACEPARENT_HEADER],
      this.fromProxy(request.socket.remoteAddress),
    );
    const trace: TraceContext =
      traceparent === undefined
        ? { requestId: request.id }
        : { requestId: request.id, traceparent };
    // The handler runs when the stream is subscribed to, so subscribe inside the context: the
    // handler and everything it awaits see it.
    return new Observable((subscriber) =>
      runWithTrace(trace, () => next.handle().subscribe(subscriber)),
    );
  }
}
