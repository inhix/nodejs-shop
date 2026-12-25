import { describe, expect, it } from 'vitest';

import { PayoutMismatchAlertJob } from './payout-mismatch-alert.job.js';
import type { StaffAlerts } from './staff-alerts.service.js';

describe('payout mismatch alert (#297)', () => {
  it('lists each difference by order number, or payment when unknown, and the total', async () => {
    const sent: { title: string; facts: readonly (readonly [string, string])[] }[] = [];
    const alerts = {
      send: (_eventId: string, _orderId: null, alert: (typeof sent)[number]) => {
        sent.push(alert);
        return Promise.resolve('sent');
      },
    } as unknown as StaffAlerts;

    await new PayoutMismatchAlertJob(alerts).handle({
      eventId: 'evt-1',
      type: 'payment.payout_mismatch',
      aggregateType: 'payout_check',
      aggregateId: '01a27d00-0000-7000-8000-000000000001',
      occurredAt: new Date().toISOString(),
      payload: {
        provider: 'liqpay',
        day: '2026-12-19',
        total: 3,
        mismatches: [
          {
            kind: 'missing_here',
            paymentId: 'foreign-1',
            orderNumber: null,
            providerAmount: 10_000,
            ourAmount: null,
          },
          {
            kind: 'missing_there',
            paymentId: 'pay-2',
            orderNumber: 100_123,
            providerAmount: null,
            ourAmount: 45_000,
          },
        ],
      },
    });

    expect(sent[0]?.title).toBe('Розбіжність виплат liqpay за 2026-12-19');
    const text = JSON.stringify(sent[0]?.facts);
    expect(text).toContain('Платіж foreign-1');
    expect(text).toContain('Замовлення №100123');
    expect(text).toContain('у магазині оплачено, у провайдера немає');
    expect(text).toContain('ще 1: повний список є у розробника');
  });
});
