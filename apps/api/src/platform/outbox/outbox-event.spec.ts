import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineEvent, envelopeSchema } from './outbox-event.js';

const orderPlaced = defineEvent('order.placed', z.object({ orderId: z.uuid() }).strict());

const envelope = {
  eventId: '0193b1c0-0000-7000-8000-000000000001',
  type: 'order.placed',
  aggregateType: 'order',
  aggregateId: '0193b1c0-0000-7000-8000-000000000002',
  occurredAt: '2026-12-09T10:00:00.000Z',
  payload: { orderId: '0193b1c0-0000-7000-8000-000000000002' },
};

describe('defineEvent', () => {
  it.each(['order', 'Order.placed', 'order.placed.twice', 'order:placed', ''])(
    'refuses the type %j',
    (type) => {
      expect(() => defineEvent(type, z.object({}))).toThrow('Event type must look like');
    },
  );
});

describe('envelopeSchema', () => {
  const schema = envelopeSchema(orderPlaced);

  it('accepts the envelope the relay sends', () => {
    expect(schema.parse(envelope)).toEqual(envelope);
  });

  it('refuses an envelope of another event type', () => {
    expect(schema.safeParse({ ...envelope, type: 'order.paid' }).success).toBe(false);
  });

  it('validates the payload with the event’s own schema', () => {
    expect(schema.safeParse({ ...envelope, payload: { orderId: 'nope' } }).success).toBe(false);
    expect(
      schema.safeParse({ ...envelope, payload: { ...envelope.payload, extra: 1 } }).success,
    ).toBe(false);
  });
});
