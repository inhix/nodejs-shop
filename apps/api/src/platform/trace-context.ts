import { AsyncLocalStorage } from 'node:async_hooks';

import { z } from 'zod';

/** What an `X-Request-Id` may hold; restricts what a proxy can inject into our logs. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * A W3C Trace Context `traceparent` (version 00): lower-case hex, and neither the trace ID nor
 * the parent ID all zeros, which the spec calls invalid. Any other value is dropped.
 */
export const TRACEPARENT_PATTERN = /^00-(?!0{32}-)[0-9a-f]{32}-(?!0{16}-)[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * Where a piece of work came from (ADR 0018, amendment): the HTTP request that caused it, and
 * the W3C `traceparent` that request arrived with, if any. Kept in async-local storage for the
 * request (and for each job the request led to), so the outbox records it without every caller
 * passing it along.
 */
export interface TraceContext {
  readonly requestId: string;
  readonly traceparent?: string;
}

export const traceContextSchema = z.object({
  requestId: z.string().regex(REQUEST_ID_PATTERN),
  traceparent: z.string().regex(TRACEPARENT_PATTERN).optional(),
});

const storage = new AsyncLocalStorage<TraceContext>();

/** Runs `fn` (and everything it awaits) with `context` as the current trace. */
export function runWithTrace<T>(context: TraceContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The current trace, or undefined outside a request and outside jobs a request led to. */
export function currentTrace(): TraceContext | undefined {
  return storage.getStore();
}

/** A trace from untrusted data (job data, a header), or undefined when it is not well formed. */
export function traceFrom(value: unknown): TraceContext | undefined {
  const parsed = traceContextSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { requestId, traceparent } = parsed.data;
  return traceparent === undefined ? { requestId } : { requestId, traceparent };
}
