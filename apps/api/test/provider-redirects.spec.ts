import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CheckboxProvider } from '../src/fiscalization/checkbox/checkbox.provider.js';
import { TelegramMessenger } from '../src/notifications/telegram/telegram-messenger.js';
import { LiqpayProvider } from '../src/payments/liqpay/liqpay.provider.js';
import { MonobankProvider } from '../src/payments/monobank/monobank.provider.js';
import { NovaPoshtaProvider } from '../src/shipping/nova-poshta/nova-poshta.provider.js';

/**
 * A provider that redirects, by mistake or taken over, must not get our keys sent on to another
 * host (#605). Real servers, because following redirects is `fetch`'s own work.
 */
describe('provider calls and redirects', () => {
  let provider: Server;
  let elsewhere: Server;
  let baseUrl: string;
  let asked = 0;
  let leaked = 0;

  const listen = (server: Server) =>
    new Promise<string>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        resolve(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
      });
    });

  beforeAll(async () => {
    elsewhere = createServer((_request, response) => {
      leaked += 1;
      response.end('{}');
    });
    const target = await listen(elsewhere);
    // 307 keeps the method, the headers and the body.
    provider = createServer((_request, response) => {
      asked += 1;
      response.writeHead(307, { location: `${target}/` }).end();
    });
    baseUrl = await listen(provider);
  });

  beforeEach(() => {
    asked = 0;
    leaked = 0;
  });

  afterAll(() => {
    provider.close();
    elsewhere.close();
  });

  const monobank = () => new MonobankProvider({ baseUrl, token: 'token' });
  const liqpay = () => new LiqpayProvider({ baseUrl, publicKey: 'public', privateKey: 'private' });
  const tokens = {
    get: () => Promise.resolve('token'),
    set: () => Promise.resolve(),
    clear: () => Promise.resolve(),
  };
  const checkbox = () =>
    new CheckboxProvider({ baseUrl, licenseKey: 'license', cashierPin: '1', tokens });
  const novaPoshta = () =>
    new NovaPoshtaProvider({ baseUrl, apiKey: 'key', wait: () => Promise.resolve() });

  it.each<[string, () => Promise<unknown>, object]>([
    ['monobank: its public key', () => monobank().warmUp(), {}],
    [
      'monobank: a refund, to be tried again',
      () => monobank().refund({ providerRef: 'invoice', amount: 1 }, 'refund'),
      { retryable: true },
    ],
    [
      'LiqPay: a refund, to be tried again',
      () => liqpay().refund({ providerRef: 'payment', amount: 1 }),
      { retryable: true },
    ],
    ['Checkbox', () => checkbox().registerInfo(), { code: 'no_answer' }],
    [
      'Nova Poshta: the outcome is unknown',
      () => novaPoshta().listPoints(1),
      { outcomeUnknown: true },
    ],
    [
      'Telegram, whose token is in the address',
      () =>
        new TelegramMessenger({ baseUrl, token: '1:token' }, -1).send({
          text: 'text',
          link: null,
          silent: false,
        }),
      { retryable: true },
    ],
  ])('%s', async (_name, call, failure) => {
    await expect(call()).rejects.toMatchObject(failure);
    expect(asked).toBeGreaterThan(0);
    expect(leaked).toBe(0);
  });
});
