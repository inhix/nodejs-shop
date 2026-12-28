import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import {
  liqpayCallbackUpdate,
  liqpayDate,
  liqpayDeadline,
  liqpayUpdate,
  toHryvnias,
  toKopiykas,
} from './liqpay-update.js';
import { LiqpayProvider } from './liqpay.provider.js';

// LiqPay's published example (docs/vendor/liqpay/checkout.md, "Signature"), checked 2026-12-08.
const VENDOR_PRIVATE_KEY = 'a4825234f4bae72a0be04eafe9e8e2bada209255';
const VENDOR_DATA =
  'eyJwdWJsaWNfa2V5IjoiaTAwMDAwMDAwIiwidmVyc2lvbiI6NywiYWN0aW9uIjoicGF5IiwiYW1vdW50IjoiMyIsImN1cnJlbmN5IjoiVUFIIiwiZGVzY3JpcHRpb24iOiJ0ZXN0Iiwib3JkZXJfaWQiOiIwMDAwMDEifQ==';
const VENDOR_SIGNATURE = '0adgJ8F2Ds5HCVkcz4AlmdLMRoIJf7IxsL3QmeFRz/s=';

const provider = (publicKey = 'i00000000', privateKey = VENDOR_PRIVATE_KEY) =>
  new LiqpayProvider({ baseUrl: 'https://liqpay.test', publicKey, privateKey });

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const sign = (data: string, key = 'sandbox_private') =>
  createHash('sha3-256')
    .update(key + data + key)
    .digest('base64');

describe('LiqPay money', () => {
  it.each([
    [734, '7.34'],
    [300, '3.00'],
    [5, '0.05'],
    [125_000, '1250.00'],
  ])('sends %i kopiykas as %s', (kopiykas, hryvnias) => {
    expect(toHryvnias(kopiykas)).toBe(hryvnias);
  });

  it.each([
    [7.34, 734],
    ['7.34', 734],
    [3, 300],
    ['1250.5', 125_050],
    [0.1, 10],
    // Each of these is off by a fraction when multiplied by 100 in floating point.
    [4.35, 435],
    [0.57, 57],
    ['19.99', 1999],
  ])('reads %s as %i kopiykas exactly', (amount, kopiykas) => {
    expect(toKopiykas(amount)).toBe(kopiykas);
  });

  it.each(['7.345', '-1', '1e3', 'abc', ''])('refuses %s', (amount) => {
    expect(toKopiykas(amount)).toBeUndefined();
  });
});

describe('LiqPay dates', () => {
  it('reads milliseconds and the UTC text format; writes expired_date in UTC', () => {
    const ms = Date.parse('2026-12-10T03:28:25.871Z');
    expect(liqpayDate(ms)?.toISOString()).toBe('2026-12-10T03:28:25.871Z');
    expect(liqpayDate(String(ms))?.getTime()).toBe(ms);
    expect(liqpayDate('2026-12-10 03:28:25')?.toISOString()).toBe('2026-12-10T03:28:25.000Z');
    expect(liqpayDate('yesterday')).toBeUndefined();
    expect(liqpayDeadline(new Date('2026-12-10T03:28:25.871Z'))).toBe('2026-12-10 03:28:25');
  });
});

describe('LiqPay signatures', () => {
  it('signs exactly like LiqPay’s published example', async () => {
    const { action } = await provider('i00000000').createPayment({
      paymentId: '000001',
      orderNumber: 1,
      amount: 300,
      expiresAt: new Date('2026-12-10T10:00:00Z'),
      returnUrl: 'https://shop.test/orders/1',
      webhookUrl: 'https://api.shop.test/webhooks/liqpay',
      locale: 'uk',
    });
    if (action.kind !== 'form') throw new Error('LiqPay opens its page with a form');
    const data = action.fields.data ?? '';
    expect(action.fields.signature).toBe(sign(data, VENDOR_PRIVATE_KEY));
    // The vendor's own data and signature verify with the same digest.
    expect(sign(VENDOR_DATA, VENDOR_PRIVATE_KEY)).toBe(VENDOR_SIGNATURE);
  });

  it('opens its page in Ukrainian for a Russian order: it has no Russian (#729)', async () => {
    const { action } = await provider('i00000000').createPayment({
      paymentId: '000001',
      orderNumber: 1,
      amount: 300,
      expiresAt: new Date('2026-12-10T10:00:00Z'),
      returnUrl: 'https://shop.test/ru/orders/1',
      webhookUrl: 'https://api.shop.test/webhooks/liqpay',
      locale: 'ru',
    });
    if (action.kind !== 'form') throw new Error('LiqPay opens its page with a form');
    const data = Buffer.from(action.fields.data ?? '', 'base64').toString();
    expect(JSON.parse(data)).toMatchObject({ language: 'uk' });
  });

  it('accepts a callback signed by our shop’s key, for our shop only', async () => {
    const client = provider('sandbox_public', 'sandbox_private');
    const ours = encode({ public_key: 'sandbox_public', order_id: 'x' });
    const theirs = encode({ public_key: 'sandbox_other', order_id: 'x' });

    expect(await client.verifyWebhook(Buffer.from(ours), sign(ours))).toBe(true);
    expect(await client.verifyWebhook(Buffer.from(theirs), sign(theirs))).toBe(false);
    expect(await client.verifyWebhook(Buffer.from(ours), sign(ours, 'sandbox_wrong'))).toBe(false);
    expect(await client.verifyWebhook(Buffer.from(`${ours} `), sign(ours))).toBe(false);
    expect(await client.verifyWebhook(Buffer.from(ours), 'short')).toBe(false);
    // The first bytes of the real signature are not the signature.
    const truncated = Buffer.from(sign(ours), 'base64').subarray(0, 8).toString('base64');
    expect(await client.verifyWebhook(Buffer.from(ours), truncated)).toBe(false);
    expect(await client.verifyWebhook(Buffer.from(ours), undefined)).toBe(false);
    // SHA-1, as LiqPay's older samples show: the sandbox refuses it on version 7, so do we.
    const sha1 = createHash('sha1')
      .update(`sandbox_private${ours}sandbox_private`)
      .digest('base64');
    expect(await client.verifyWebhook(Buffer.from(ours), sha1)).toBe(false);
  });
});

describe('LiqPay updates', () => {
  const base = {
    order_id: 'pay-1',
    payment_id: 2_496_001,
    amount: 7.34,
    currency: 'UAH',
    end_date: 1_796_870_905_871,
    public_key: 'sandbox_public',
  };

  it.each([
    ['success', 'succeeded'],
    ['wait_compensation', 'succeeded'],
    ['failure', 'failed'],
    ['error', 'failed'],
    // Declined, the page still open for another try (sandbox, #149).
    ['try_again', 'failed'],
    ['reversed', 'reversed'],
    ['processing', 'processing'],
    ['3ds_verify', 'processing'],
    ['otp_verify', 'processing'],
    ['wait_accept', 'processing'],
    ['wait_secure', 'processing'],
    ['hold_wait', 'ignored'],
    ['subscribed', 'ignored'],
    ['something_new', 'ignored'],
  ])('maps %s to %s', (status, expected) => {
    expect(liqpayCallbackUpdate(encode({ ...base, status })).status).toBe(expected);
  });

  it('keeps a decline’s error code as the failure reason', () => {
    const update = liqpayCallbackUpdate(
      encode({ ...base, status: 'try_again', err_code: 'limit' }),
    );
    expect(update).toMatchObject({ status: 'failed', failureReason: 'limit' });
  });

  it('keys the update, reads the amount exactly, and keeps no personal or card data', () => {
    const update = liqpayCallbackUpdate(
      encode({
        ...base,
        status: 'failure',
        err_code: 'limit',
        ip: '203.0.113.7',
        sender_first_name: 'Олена',
        sender_phone: '380501234567',
        sender_card_mask2: '424242*42',
        sender_iban: 'UA213223130000026007233566001',
        card_token: 'secret-token',
      }),
    );
    expect(update).toMatchObject({
      provider: 'liqpay',
      providerRef: 'pay-1',
      amount: 734,
      currency: 'UAH',
      failureReason: 'limit',
      dedupKey: '2496001:failure:1796870905871',
    });
    expect(JSON.stringify(update.payload)).not.toMatch(
      /203\.0\.113|Олена|380501234567|424242|UA2132|secret-token|sandbox_public/,
    );
  });

  it('records data that does not parse as ignored, keyed by its content', () => {
    const garbage = liqpayCallbackUpdate('bm90IGpzb24=');
    expect(garbage).toMatchObject({
      status: 'ignored',
      providerRef: '',
      payload: { unreadable: true },
    });
    expect(liqpayCallbackUpdate('bm90IGpzb24=').dedupKey).toBe(garbage.dedupKey);
  });
});

describe('LiqPay status checks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function answer(body: unknown) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json(body)));
  }

  const notFound = { result: 'error', status: 'error', err_code: 'payment_not_found' };

  it('reports nothing for a page not opened yet, and expiry once its deadline passed', async () => {
    answer(notFound);
    const client = provider('sandbox_public', 'sandbox_private');
    expect(
      await client.fetchStatus({ providerRef: 'pay-1', expiresAt: new Date(Date.now() + 60_000) }),
    ).toBeNull();
    // Two minutes for a payment made in the last second (#484 X2).
    const closing = new Date(Date.now() - 60_000);
    expect(await client.fetchStatus({ providerRef: 'pay-1', expiresAt: closing })).toBeNull();
    const closed = new Date(Date.now() - 180_000);
    expect(await client.fetchStatus({ providerRef: 'pay-1', expiresAt: closed })).toMatchObject({
      status: 'expired',
      modifiedAt: closed,
      dedupKey: 'pay-1:expired',
    });
  });

  it('throws for a refusal or an answer about another payment', async () => {
    const client = provider('sandbox_public', 'sandbox_private');
    answer({ result: 'error', status: 'error', err_code: 'invalid_signature' });
    await expect(client.fetchStatus({ providerRef: 'pay-1', expiresAt: null })).rejects.toThrow(
      /invalid_signature/,
    );
    answer({
      result: 'ok',
      order_id: 'pay-2',
      status: 'success',
      amount: 1,
      currency: 'UAH',
      end_date: 1,
    });
    await expect(client.fetchStatus({ providerRef: 'pay-1', expiresAt: null })).rejects.toThrow();
  });
});

describe('LiqPay refunds (#255)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const client = () => provider('sandbox_public', 'sandbox_private');
  const sentParams = (spy: MockInstance<typeof fetch>) => {
    const body = spy.mock.calls[0]?.[1]?.body;
    const data = new URLSearchParams(typeof body === 'string' ? body : '').get('data') ?? '';
    return JSON.parse(Buffer.from(data, 'base64').toString()) as Record<string, unknown>;
  };

  it('refunds the whole payment by our order_id, in hryvnias', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ result: 'ok', status: 'reversed', payment_id: 1 }));
    expect(await client().refund({ providerRef: 'pay-1', amount: 123_450 })).toEqual({
      status: 'succeeded',
      modifiedAt: null,
      failureReason: null,
    });
    expect(sentParams(spy)).toMatchObject({
      action: 'refund',
      order_id: 'pay-1',
      amount: '1234.50',
      public_key: 'sandbox_public',
    });
  });

  it('waits for confirmation on any other ok status, and fails on a refusal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ result: 'ok', status: 'processing', wait_amount: true }),
    );
    expect((await client().refund({ providerRef: 'pay-1', amount: 100 })).status).toBe(
      'processing',
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ result: 'error', status: 'error', err_code: 'payment_not_found' }),
    );
    expect(await client().refund({ providerRef: 'pay-1', amount: 100 })).toEqual({
      status: 'failed',
      modifiedAt: null,
      failureReason: 'payment_not_found',
    });
  });

  it.each(['failure', 'error'])(
    'takes ok with the status %s for a refusal (#472 T14)',
    async (status) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ result: 'ok', status }));
      expect(await client().refund({ providerRef: 'pay-1', amount: 100 })).toEqual({
        status: 'failed',
        modifiedAt: null,
        failureReason: status,
      });
    },
  );

  it.each([
    ['success', 'succeeded'],
    ['reversed', 'ignored'],
  ])('notices a part returned of a payment that reads %s (#472 T13)', (status, expected) => {
    const of = (refund_amount?: unknown) =>
      liqpayUpdate({
        order_id: 'pay-1',
        payment_id: 7,
        status,
        amount: 10,
        currency: 'UAH',
        end_date: 1_766_131_200_000,
        refund_amount,
      });
    expect(of('4.00')).toMatchObject({ status: expected, partlyReversed: true });
    expect(of()?.partlyReversed).toBe(false);
    // Another part, with the same date, is another update.
    expect(new Set([of()?.dedupKey, of('4.00')?.dedupKey, of('6.00')?.dedupKey]).size).toBe(3);
  });

  it.each([true, 'true', 1])(
    'does not call a refund done that comes from later payments: wait_amount %s (#472 T6)',
    async (wait_amount) => {
      const waiting = { result: 'ok', status: 'reversed', wait_amount };
      const answers = (body: object) =>
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(body));
      answers(waiting);
      expect(await client().refund({ providerRef: 'pay-1', amount: 100 })).toMatchObject({
        status: 'processing',
        fromFutureIncome: true,
      });

      const payment = {
        order_id: 'pay-1',
        amount: 1,
        currency: 'UAH',
        end_date: 1_766_131_200_000,
      };
      const status = () => client().fetchStatus({ providerRef: 'pay-1', expiresAt: null });
      answers({ ...waiting, ...payment });
      const first = await status();
      expect(first).toMatchObject({ status: 'reversed', fromFutureIncome: true });
      answers({ ...waiting, ...payment, wait_amount: false });
      const confirmed = await status();
      expect(confirmed?.fromFutureIncome).toBeUndefined();
      // The confirmation is not dropped as a repeat of the first update.
      expect(confirmed?.dedupKey).not.toBe(first?.dedupKey);
    },
  );

  it('is done when the money comes from the account (wait_amount false)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ result: 'ok', status: 'reversed', wait_amount: false }),
    );
    expect((await client().refund({ providerRef: 'pay-1', amount: 100 })).status).toBe('succeeded');
  });

  it('retries an answer it cannot read: it is no refusal (#472 T7, #484 X1)', async () => {
    const status = () => client().fetchStatus({ providerRef: 'pay-1', expiresAt: null });
    const answers = (response: Response) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);

    answers(new Response('<html>maintenance</html>'));
    await expect(client().refund({ providerRef: 'pay-1', amount: 1 })).rejects.toMatchObject({
      retryable: true,
    });
    answers(new Response('{"result":"ok","sta'));
    await expect(status()).rejects.toMatchObject({ retryable: true });
    answers(Response.json({ result: 'ok' }));
    await expect(status()).rejects.toMatchObject({ retryable: true });
    answers(Response.json({ result: 'error', err_code: 'shop_blocked' }));
    await expect(status()).rejects.toMatchObject({ retryable: false });
  });

  it('throws a retryable error when LiqPay does not answer, a final one for a 4xx', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client().refund({ providerRef: 'p', amount: 1 })).rejects.toMatchObject({
      retryable: true,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 502 }));
    await expect(client().refund({ providerRef: 'p', amount: 1 })).rejects.toMatchObject({
      retryable: true,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(client().refund({ providerRef: 'p', amount: 1 })).rejects.toMatchObject({
      retryable: false,
    });
  });
});

describe('LiqPay payment archive (#297)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const client = () => provider('sandbox_public', 'sandbox_private');
  const sentParams = (spy: MockInstance<typeof fetch>) => {
    const body = spy.mock.calls[0]?.[1]?.body;
    const data = new URLSearchParams(typeof body === 'string' ? body : '').get('data') ?? '';
    return JSON.parse(Buffer.from(data, 'base64').toString()) as Record<string, unknown>;
  };

  it('asks for the period in milliseconds and reads the sandbox answer shape', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        result: 'success',
        data: [
          {
            order_id: 'pay-1',
            status: 'success',
            amount: 450.5,
            currency: 'UAH',
            create_date: 1_766_131_200_000,
            end_date: 1_766_131_260_000,
            sender_first_name: 'Тест',
            sender_card_mask2: '424242*42',
            ip: '203.0.113.7',
          },
          { order_id: 'pay-2', status: 'reversed', amount: 100, create_date: 1_766_131_200_000 },
          { order_id: 'pay-3', status: 'failure', amount: 5, create_date: 1_766_131_200_000 },
          // Paid, credited in the next settlement (#423 M4).
          {
            order_id: 'pay-4',
            status: 'wait_compensation',
            amount: 7,
            create_date: 1_766_131_200_000,
          },
        ],
      }),
    );

    const settled = await client().settledPayments(new Date(1_000), new Date(2_000));

    expect(sentParams(spy)).toMatchObject({
      action: 'reports',
      version: 7,
      date_from: '1000',
      date_to: '2000',
    });
    expect(settled).toEqual([
      { paymentId: 'pay-1', amount: 45_050, at: new Date(1_766_131_260_000), refunded: false },
      { paymentId: 'pay-2', amount: 10_000, at: new Date(1_766_131_200_000), refunded: true },
      { paymentId: 'pay-4', amount: 700, at: new Date(1_766_131_200_000), refunded: false },
    ]);
    expect(JSON.stringify(settled)).not.toMatch(/Тест|424242|203\.0/);
  });

  it('keeps a payment whose sum or date it cannot read (#423 M14)', async () => {
    const row = { status: 'success', amount: 5, create_date: 1_766_131_200_000 };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        result: 'success',
        data: [
          { ...row, order_id: 'a', amount: '1e3' },
          { ...row, order_id: 'b', end_date: '2025-12-19 08:01:00' },
          { ...row, order_id: 'c', end_date: 'soon' },
          { ...row, order_id: 'd', create_date: 'soon' },
        ],
      }),
    );
    expect(await client().settledPayments(new Date(0), new Date(1))).toEqual([
      { paymentId: 'a', amount: null, at: new Date(1_766_131_200_000), refunded: false },
      { paymentId: 'b', amount: 500, at: new Date('2025-12-19T08:01:00Z'), refunded: false },
      { paymentId: 'c', amount: 500, at: new Date(1_766_131_200_000), refunded: false },
      { paymentId: 'd', amount: 500, at: null, refunded: false },
    ]);
  });

  it('fails a refusal for good and retries nonsense', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ result: 'error', err_code: 'invalid_signature' }),
    );
    await expect(client().settledPayments(new Date(0), new Date(1))).rejects.toMatchObject({
      retryable: false,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ result: 'ok' }));
    await expect(client().settledPayments(new Date(0), new Date(1))).rejects.toMatchObject({
      retryable: true,
    });
  });
});
