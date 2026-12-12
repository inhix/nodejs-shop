/**
 * `pnpm --filter @shop/api fake:payments` (docs/runbooks/payment-sandbox.md, #179): local
 * stand-ins for monobank and LiqPay, for development only. Never imported by the app.
 *
 * Reads `FAKE_PAYMENTS_PORT` (default 3009) and the same `LIQPAY_PUBLIC_KEY` and
 * `LIQPAY_PRIVATE_KEY` as the API, from the root `.env`.
 */
import { createServer } from 'node:http';

import { createFakePaymentProviders } from './fake-payment-providers.js';

const port = Number(process.env.FAKE_PAYMENTS_PORT ?? '3009');
const baseUrl = `http://127.0.0.1:${String(port)}`;

const handler = createFakePaymentProviders({
  ...(process.env.MONOBANK_TOKEN === undefined
    ? {}
    : { monobankToken: process.env.MONOBANK_TOKEN }),
  baseUrl,
  ...(process.env.LIQPAY_PUBLIC_KEY === undefined
    ? {}
    : { liqpayPublicKey: process.env.LIQPAY_PUBLIC_KEY }),
  ...(process.env.LIQPAY_PRIVATE_KEY === undefined
    ? {}
    : { liqpayPrivateKey: process.env.LIQPAY_PRIVATE_KEY }),
  log: (line) => process.stdout.write(`${line}\n`),
});

createServer((request, response) => {
  void handler(request, response);
}).listen(port, '127.0.0.1', () => {
  process.stdout.write(
    [
      `Fake payment providers on ${baseUrl} (development only).`,
      'Point the API at them in the root .env, then restart pnpm dev:',
      `  MONOBANK_API_URL=${baseUrl}/monobank`,
      `  LIQPAY_API_URL=${baseUrl}/liqpay`,
      '',
    ].join('\n'),
  );
});
