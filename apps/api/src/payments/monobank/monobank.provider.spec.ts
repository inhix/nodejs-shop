import { afterEach, describe, expect, it, vi } from 'vitest';

import { MonobankProvider } from './monobank.provider.js';

const provider = () => new MonobankProvider({ baseUrl: 'https://monobank.test', token: 'token' });

describe('monobank refunds (#255)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cancels the whole invoice with our refund ID as extRef, and no amount', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        status: 'success',
        createdDate: '2026-12-16T10:00:00Z',
        modifiedDate: '2026-12-16T10:00:05Z',
      }),
    );

    expect(await provider().refund({ providerRef: 'inv-1', amount: 90_000 }, 'refund-1')).toEqual({
      status: 'succeeded',
      modifiedAt: new Date('2026-12-16T10:00:05Z'),
      failureReason: null,
    });
    const [url, init] = spy.mock.calls[0] ?? [];
    expect(url).toBe('https://monobank.test/api/merchant/invoice/cancel');
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toEqual({
      invoiceId: 'inv-1',
      extRef: 'refund-1',
    });
  });

  it('maps processing and failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'processing' }));
    expect(await provider().refund({ providerRef: 'inv-1', amount: 1 }, 'r')).toEqual({
      status: 'processing',
      modifiedAt: null,
      failureReason: null,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'failure' }));
    expect((await provider().refund({ providerRef: 'inv-1', amount: 1 }, 'r')).status).toBe(
      'failed',
    );
  });

  it('refuses for good on a 400 (e.g. nothing to refund), retryably on a 5xx', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ errCode: 'BAD_REQUEST', errText: 'invalid' }, { status: 400 }),
    );
    await expect(provider().refund({ providerRef: 'inv-1', amount: 1 }, 'r')).rejects.toMatchObject(
      {
        retryable: false,
      },
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(provider().refund({ providerRef: 'inv-1', amount: 1 }, 'r')).rejects.toMatchObject(
      {
        retryable: true,
      },
    );
  });
});

describe('monobank statement (#297)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks for the period in seconds and keeps only successes, marking refunded ones', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        list: [
          {
            invoiceId: 'inv-1',
            reference: 'pay-1',
            status: 'success',
            amount: 45_000,
            date: '2026-12-19T10:00:00+02:00',
            maskedPan: '444403******1902',
          },
          {
            invoiceId: 'inv-2',
            reference: 'pay-2',
            status: 'success',
            amount: 10_000,
            date: '2026-12-19T11:00:00+02:00',
            cancelList: [{ amount: 10_000 }],
          },
          {
            invoiceId: 'inv-3',
            reference: 'pay-3',
            status: 'failure',
            amount: 500,
            date: '2026-12-19T12:00:00Z',
          },
        ],
      }),
    );

    const settled = await provider().settledPayments(
      new Date('2026-12-18T22:00:00Z'),
      new Date('2026-12-19T22:00:00Z'),
    );

    expect(spy.mock.calls[0]?.[0]).toBe(
      'https://monobank.test/api/merchant/statement?from=1797631200&to=1797717600',
    );
    expect(settled).toEqual([
      { paymentId: 'pay-1', amount: 45_000, at: new Date('2026-12-19T08:00:00Z'), refunded: false },
      { paymentId: 'pay-2', amount: 10_000, at: new Date('2026-12-19T09:00:00Z'), refunded: true },
    ]);
    expect(JSON.stringify(settled)).not.toContain('444403');
  });

  it('counts only refunds that did not fail, and a part as a part (#423 M14)', async () => {
    const payment = { status: 'success', amount: 10_000, date: '2026-12-19T11:00:00Z' };
    const lists = [
      [{ status: 'failure', amount: 10_000 }],
      [
        { status: 'failure', amount: 10_000 },
        { status: 'processing', amount: 10_000 },
      ],
      [{ status: 'success', amount: 4_000 }],
      [
        { status: 'success', amount: 4_000 },
        { status: 'success', amount: 6_000 },
      ],
      [{ status: 'success', amount: 'x' }],
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        list: lists.map((cancelList, index) => ({
          ...payment,
          reference: String(index),
          cancelList,
        })),
      }),
    );

    const settled = await provider().settledPayments(new Date(0), new Date(1000));

    expect(settled.map(({ amount, refunded }) => [amount, refunded])).toEqual([
      [10_000, false],
      [10_000, true],
      [6_000, false],
      [10_000, true],
      [10_000, true],
    ]);
  });

  it('retries an answer it cannot read', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ items: [] }));
    await expect(provider().settledPayments(new Date(0), new Date(1000))).rejects.toMatchObject({
      retryable: true,
    });
  });
});

describe('monobank status answers (#484 X1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const invoice = { invoiceId: 'inv-1', status: 'success', amount: 100, ccy: 980 };
  const statusOf = (body: unknown) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(body));
    return provider().fetchStatus({ providerRef: 'inv-1', expiresAt: null });
  };

  it('lists the refund requests, a status we do not know as still running', async () => {
    const update = await statusOf({
      ...invoice,
      cancelList: [
        { status: 'failure', extRef: 'refund-1' },
        { status: 'success' },
        { status: 'something new', extRef: 'refund-2' },
      ],
    });
    expect(update.refundRequests).toEqual([
      { refundId: 'refund-1', status: 'failed' },
      { refundId: null, status: 'succeeded' },
      { refundId: 'refund-2', status: 'processing' },
    ]);
  });

  it('takes a list it cannot read as a refund still running, and no list as none', async () => {
    expect((await statusOf({ ...invoice, cancelList: 'x' })).refundRequests).toEqual([
      { refundId: null, status: 'processing' },
    ]);
    expect((await statusOf(invoice)).refundRequests).toEqual([]);
  });

  it('retries an answer it cannot read', async () => {
    await expect(statusOf({ unexpected: true })).rejects.toMatchObject({ retryable: true });
  });
});
