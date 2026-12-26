import { z } from 'zod';

import { traceContextSchema } from '../trace-context.js';

/** `<aggregate>.<verb>` in snake_case, e.g. `order.placed`; the table's CHECK matches it. */
const EVENT_TYPE = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;

/**
 * A domain event a module publishes through the outbox (ADR 0018). Defined in the producing
 * module, e.g. `orders/orders.events.ts`; consumers import the definition and declare it as
 * `consumes` on their job handler (#157, decision 1).
 *
 * The payload holds IDs and small facts, never personal data. Consumers read the current
 * state through the owning module's service: events can arrive late or out of order.
 */
export interface OutboxEvent<P extends Readonly<Record<string, unknown>>> {
  readonly type: string;
  readonly schema: z.ZodType<P>;
}

export type AnyOutboxEvent = OutboxEvent<Readonly<Record<string, unknown>>>;

export function defineEvent<P extends Readonly<Record<string, unknown>>>(
  type: string,
  schema: z.ZodType<P>,
): OutboxEvent<P> {
  if (!EVENT_TYPE.test(type)) throw new Error(`Event type must look like order.placed: ${type}`);
  return { type, schema };
}

/** What a consumer's job carries: the event and where it came from. */
export interface EventEnvelope<P> {
  readonly eventId: string;
  readonly type: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  /** When the producer wrote it (ISO 8601). */
  readonly occurredAt: string;
  readonly payload: P;
  /**
   * The HTTP request behind the event, when one was (ADR 0018, amendment). The job runner binds
   * it to the job's logs and to events the job writes; handlers need not read it.
   */
  readonly requestId?: string;
  /** That request's W3C `traceparent`; unset until the API creates traces itself (#625). */
  readonly traceparent?: string;
}

/** The job data schema for a consumer of `event`: use it as the handler's `schema`. */
export function envelopeSchema<P extends Readonly<Record<string, unknown>>>(
  event: OutboxEvent<P>,
): z.ZodType<EventEnvelope<P>> {
  return z
    .object({
      eventId: z.uuid(),
      type: z.literal(event.type),
      aggregateType: z.string().min(1),
      aggregateId: z.uuid(),
      occurredAt: z.iso.datetime({ offset: true }),
      payload: event.schema,
      requestId: traceContextSchema.shape.requestId.optional(),
      traceparent: traceContextSchema.shape.traceparent,
    })
    .strict();
}
