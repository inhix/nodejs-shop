import { generateKeyPairSync, createSign } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { monobankUpdate } from './monobank-update.js';
import { MonobankProvider } from './monobank.provider.js';

// monobank's published test vector (docs/vendor/monobank/acquiring.md, "Signature"), checked on
// 2026-12-08: this key, this signature, and exactly these 582 bytes.
const VENDOR_KEY =
  'LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUZrd0V3WUhLb1pJemowQ0FRWUlLb1pJemowREFRY0RRZ0FFQUc1LzZ3NnZubGJZb0ZmRHlYWE4vS29CbVVjTgo3NWJSUWg4MFBhaEdldnJoanFCQnI3OXNSS0JSbnpHODFUZVQ5OEFOakU1c0R3RmZ5Znhub0ZJcmZBPT0KLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==';
const VENDOR_SIGNATURE =
  'MEUCIQC/mVKhi8FKoayul2Mim3E2oaIOCNJk5dEXxTqbkeJSOQIgOM0hsW0qcP2H8iXy1aQYpmY0SJWEaWur7nQXlKDCFxA=';
const VENDOR_BODY = `{
  "invoiceId": "p2_9ZgpZVsl3",
  "status": "created",
  "failureReason": "string",
  "amount": 4200,
  "ccy": 980,
  "finalAmount": 4200,
  "createdDate": "2019-08-24T14:15:22Z",
  "modifiedDate": "2019-08-24T14:15:22Z",
  "reference": "84d0070ee4e44667b31371d8f8813947",
  "cancelList": [
    {
      "status": "processing",
      "amount": 4200,
      "ccy": 980,
      "createdDate": "2019-08-24T14:15:22Z",
      "modifiedDate": "2019-08-24T14:15:22Z",
      "approvalCode": "662476",
      "rrn": "060189181768",
      "extRef": "635ace02599849e981b2cd7a65f417fe"
    }
  ]
}`;

/** `fetch` answering monobank's pubkey endpoint with each key in turn; counts the calls. */
function keyServer(...keysBase64: string[]) {
  let calls = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    const key = keysBase64[Math.min(calls, keysBase64.length - 1)];
    calls += 1;
    return Promise.resolve(Response.json({ key }));
  });
  return { calls: () => calls };
}

function ownKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  return {
    keyBase64: Buffer.from(pem).toString('base64'),
    sign: (body: string) => createSign('SHA256').update(body).sign(privateKey).toString('base64'),
  };
}

const provider = () => new MonobankProvider({ baseUrl: 'https://monobank.test', token: 'token' });

describe('monobank webhook signatures', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accepts monobank’s own published example', async () => {
    keyServer(VENDOR_KEY);
    expect(await provider().verifyWebhook(Buffer.from(VENDOR_BODY), VENDOR_SIGNATURE)).toBe(true);
  });

  it('refuses the example with one byte changed, a wrong or a missing signature', async () => {
    keyServer(VENDOR_KEY);
    const client = provider();
    expect(
      await client.verifyWebhook(
        Buffer.from(VENDOR_BODY.replace('4200', '4201')),
        VENDOR_SIGNATURE,
      ),
    ).toBe(false);
    // The page shows the body with 2 more spaces per line; those bytes do not verify (3a).
    const reindented = VENDOR_BODY.split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
    expect(await client.verifyWebhook(Buffer.from(reindented), VENDOR_SIGNATURE)).toBe(false);
    expect(await client.verifyWebhook(Buffer.from(VENDOR_BODY), 'bm90IGEgc2lnbmF0dXJl')).toBe(
      false,
    );
    expect(await client.verifyWebhook(Buffer.from(VENDOR_BODY), undefined)).toBe(false);
  });

  it('fetches the key again after monobank rotates it, at most once a minute', async () => {
    const old = ownKey();
    const rotated = ownKey();
    const server = keyServer(old.keyBase64, rotated.keyBase64);
    const client = provider();
    await client.warmUp();
    const body = '{"invoiceId":"x"}';

    expect(await client.verifyWebhook(Buffer.from(body), rotated.sign(body))).toBe(true);
    expect(server.calls()).toBe(2);
    // Garbage right after: no new fetch within the minute.
    expect(await client.verifyWebhook(Buffer.from(body), old.sign('other'))).toBe(false);
    expect(server.calls()).toBe(2);
  });

  it('may fetch the key again once the minute has passed (#181 T4)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const first = ownKey();
      const second = ownKey();
      const third = ownKey();
      const server = keyServer(first.keyBase64, second.keyBase64, third.keyBase64);
      const client = provider();
      await client.warmUp();
      const body = '{"invoiceId":"x"}';
      expect(await client.verifyWebhook(Buffer.from(body), second.sign(body))).toBe(true);
      expect(server.calls()).toBe(2);

      vi.setSystemTime(Date.now() + 61_000);

      expect(await client.verifyWebhook(Buffer.from(body), third.sign(body))).toBe(true);
      expect(server.calls()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('monobankUpdate', () => {
  const base = {
    invoiceId: 'inv-1',
    amount: 250_000,
    ccy: 980,
    modifiedDate: '2026-12-10T10:00:00.000Z',
  };

  it.each([
    ['processing', 'processing'],
    ['success', 'succeeded'],
    ['failure', 'failed'],
    ['expired', 'expired'],
    ['reversed', 'reversed'],
    ['created', 'ignored'],
    ['hold', 'ignored'],
    ['something_new', 'ignored'],
  ])('maps %s to %s', (status, expected) => {
    expect(monobankUpdate({ ...base, status }).status).toBe(expected);
  });

  it('maps 980 to UAH, keys the update, and keeps no card or wallet data', () => {
    const update = monobankUpdate({
      ...base,
      status: 'failure',
      errCode: '59',
      paymentInfo: { maskedPan: '444403******1902' },
      walletData: { cardToken: 't' },
    });
    expect(update).toMatchObject({
      currency: 'UAH',
      failureReason: '59',
      dedupKey: 'inv-1:failure:2026-12-10T10:00:00.000Z',
    });
    expect(JSON.stringify(update.payload)).not.toMatch(/maskedPan|cardToken|444403/);
    expect(monobankUpdate({ ...base, status: 'success', ccy: 840 }).currency).toBe('ISO840');
  });
});
