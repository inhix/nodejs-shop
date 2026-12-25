import { createServer } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../config/config.js';
import { SEND_LEASE_MS } from '../notifications/email.service.js';
import { emailSender } from '../notifications/notifications.module.js';
import { S3ObjectStorage } from './storage/s3-object-storage.js';

const KEYS = { id: 'test-access-key', secret: 'test-secret-key' };
const GAVE_UP = Symbol('still waiting');

/** What the call failed with and after how long, or `GAVE_UP` if it is still waiting then. */
async function failureOf(call: Promise<unknown>, giveUpMs: number) {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const error = await Promise.race([
    call.then(
      () => 'answered',
      (reason: unknown) => reason,
    ),
    new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve(GAVE_UP);
      }, giveUpMs);
    }),
  ]);
  clearTimeout(timer);
  return { error, ms: performance.now() - started };
}

// Real servers and real time: whether the SDK's own limits work is what these check (#427 O2).
describe('AWS calls to a service that stops answering', { timeout: 30_000 }, () => {
  const servers: Server[] = [];
  let silent: string;
  let stalling: string;

  async function listen(handler: RequestListener): Promise<string> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  function storage(endpoint: string): S3ObjectStorage {
    return new S3ObjectStorage({
      S3_BUCKET: 'shop-media',
      S3_REGION: 'eu-central-1',
      S3_ENDPOINT: endpoint,
      S3_ACCESS_KEY_ID: KEYS.id,
      S3_SECRET_ACCESS_KEY: KEYS.secret,
      ASSETS_BASE_URL: endpoint,
    });
  }

  beforeAll(async () => {
    silent = await listen(() => undefined);
    stalling = await listen((_request, response) => {
      response.writeHead(200, { 'content-length': '64' });
      response.write('half');
    });
    vi.stubEnv('AWS_ENDPOINT_URL_SESV2', silent);
    vi.stubEnv('AWS_ACCESS_KEY_ID', KEYS.id);
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', KEYS.secret);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  it.concurrent('an email send ends well inside its claim, and may be retried', async () => {
    const sender = emailSender({
      EMAIL_SENDER: 'ses',
      SES_REGION: 'eu-central-1',
    } as AppConfig);
    const send = sender?.send({
      from: { address: 'no-reply@shop.example.ua', name: null },
      replyTo: 'help@shop.example.ua',
      to: 'olena@example.com',
      subject: 'Тема',
      text: 'Текст',
      html: '<p>Текст</p>',
      tags: {},
    });

    const { error, ms } = await failureOf(send ?? Promise.resolve(), 20_000);

    expect(error).toMatchObject({ name: 'EmailSendError', code: 'TimeoutError', retryable: true });
    expect(ms).toBeLessThan(SEND_LEASE_MS / 4);
  });

  it.concurrent('a storage call ends, after the SDK’s own retries', async () => {
    const { error } = await failureOf(storage(silent).head('products/a.jpg'), 25_000);

    expect(error).toMatchObject({ name: 'TimeoutError' });
  });

  it.concurrent('reading a file that stops halfway ends too', async () => {
    const { error } = await failureOf(storage(stalling).readStart('products/a.jpg', 64), 20_000);

    expect(error).toMatchObject({ name: 'TimeoutError' });
  });
});
