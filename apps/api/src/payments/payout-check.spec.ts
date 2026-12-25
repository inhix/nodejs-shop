import { describe, expect, it } from 'vitest';

import { comparePayouts, previousKyivDay } from './payout-check.js';

const day = { from: new Date('2026-12-18T22:00:00Z'), to: new Date('2026-12-19T22:00:00Z') };
const at = (iso: string) => new Date(iso);

describe('the payout check (#297)', () => {
  it('reports money we did not record, money that never arrived, and a different amount', () => {
    const provider = [
      { paymentId: 'a', amount: 100, at: at('2026-12-19T10:00:00Z') },
      { paymentId: 'b', amount: 200, at: at('2026-12-19T11:00:00Z') },
      { paymentId: 'c', amount: 300, at: at('2026-12-19T12:00:00Z') },
    ];
    const ours = [
      { paymentId: 'a', amount: 100, at: at('2026-12-19T10:00:01Z') },
      { paymentId: 'c', amount: 350, at: at('2026-12-19T12:00:00Z') },
      { paymentId: 'd', amount: 400, at: at('2026-12-19T13:00:00Z') },
    ];
    expect(comparePayouts(day, provider, ours)).toEqual([
      { kind: 'missing_here', paymentId: 'b', providerAmount: 200, ourAmount: null },
      { kind: 'amount', paymentId: 'c', providerAmount: 300, ourAmount: 350 },
      { kind: 'missing_there', paymentId: 'd', providerAmount: null, ourAmount: 400 },
    ]);
  });

  it('reports a sum the provider sent unreadably, and a payment without a date (#423 M14)', () => {
    const provider = [
      { paymentId: 'known', amount: null, at: at('2026-12-19T10:00:00Z') },
      { paymentId: 'undated', amount: 100, at: null },
      { paymentId: 'undated-known', amount: 100, at: null },
    ];
    const ours = ['known', 'undated-known'].map((paymentId) => ({
      paymentId,
      amount: 100,
      at: at('2026-12-19T10:00:00Z'),
    }));
    expect(comparePayouts(day, provider, ours)).toEqual([
      { kind: 'amount', paymentId: 'known', providerAmount: null, ourAmount: 100 },
      { kind: 'missing_here', paymentId: 'undated', providerAmount: 100, ourAmount: null },
    ]);
  });

  it('does not report a payment timed on the other side of midnight by the other side', () => {
    const provider = [{ paymentId: 'late', amount: 100, at: at('2026-12-19T21:58:00Z') }];
    // We recorded it at 00:02 Kyiv: the next day, but within the hour after this one.
    const ours = [{ paymentId: 'late', amount: 100, at: at('2026-12-19T22:02:00Z') }];
    expect(comparePayouts(day, provider, ours)).toEqual([]);
  });

  it('does not report our payment late in the day that the provider timed just after midnight', () => {
    const ours = [{ paymentId: 'late', amount: 100, at: at('2026-12-19T21:58:00Z') }];
    const provider = [{ paymentId: 'late', amount: 100, at: at('2026-12-19T22:02:00Z') }];
    expect(comparePayouts(day, provider, ours)).toEqual([]);
  });

  it('finds the previous Kyiv day, in winter (UTC+2) and in summer (UTC+3)', () => {
    expect(previousKyivDay(new Date('2026-12-20T04:00:00Z'))).toEqual({
      from: new Date('2026-12-18T22:00:00Z'),
      to: new Date('2026-12-19T22:00:00Z'),
      label: '2026-12-19',
    });
    expect(previousKyivDay(new Date('2026-07-15T03:00:00Z'))).toEqual({
      from: new Date('2026-07-13T21:00:00Z'),
      to: new Date('2026-07-14T21:00:00Z'),
      label: '2026-07-14',
    });
  });

  it('handles the night the clocks go back (a 25-hour day)', () => {
    // 2026-10-25: Kyiv goes from UTC+3 to UTC+2.
    expect(previousKyivDay(new Date('2026-10-26T04:00:00Z'))).toEqual({
      from: new Date('2026-10-24T21:00:00Z'),
      to: new Date('2026-10-25T22:00:00Z'),
      label: '2026-10-25',
    });
  });
});
