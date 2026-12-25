import { inspect } from 'node:util';

import { SESv2Client } from '@aws-sdk/client-sesv2';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { serializeError } from '../../logging/error-serializer.js';
import { EmailSendError } from '../email-sender.js';
import type { EmailMessage } from '../email-sender.js';
import { MailpitEmailSender } from './mailpit-email-sender.js';
import { SesEmailSender } from './ses-email-sender.js';

const message: EmailMessage = {
  from: { address: 'no-reply@shop.example.ua', name: 'Магазин, ТОВ' },
  replyTo: 'help@shop.example.ua',
  to: 'olena@example.com',
  subject: 'Замовлення №1 прийнято',
  text: 'Текст',
  html: '<p>Текст</p>',
  tags: { template: 'order_placed' },
};

const SES = 'https://email.eu-central-1.amazonaws.com';

describe('SES sender (#263)', () => {
  const server = setupServer();
  const sent: unknown[] = [];
  const client = new SESv2Client({
    region: 'eu-central-1',
    maxAttempts: 1,
    credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret' },
  });

  beforeAll(() => {
    server.listen({ onUnhandledFrame: 'error' });
  });
  afterEach(() => {
    server.resetHandlers();
    sent.length = 0;
  });
  afterAll(() => {
    server.close();
  });

  function answer(status: number, body: object, errorType?: string) {
    server.use(
      http.post(`${SES}/v2/email/outbound-emails`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(body, {
          status,
          headers: errorType === undefined ? {} : { 'x-amzn-ErrorType': errorType },
        });
      }),
    );
  }

  it('sends one simple email with both parts, the tags and the configuration set', async () => {
    answer(200, { MessageId: 'ses-message-1' });

    const result = await new SesEmailSender(client, 'shop-transactional').send(message);

    expect(result).toEqual({ messageId: 'ses-message-1' });
    expect(sent[0]).toEqual({
      FromEmailAddress: '=?UTF-8?B?0JzQsNCz0LDQt9C40L0sINCi0J7Qkg==?= <no-reply@shop.example.ua>',
      Destination: { ToAddresses: ['olena@example.com'] },
      ReplyToAddresses: ['help@shop.example.ua'],
      Content: {
        Simple: {
          Subject: { Data: 'Замовлення №1 прийнято', Charset: 'UTF-8' },
          Body: {
            Text: { Data: 'Текст', Charset: 'UTF-8' },
            Html: { Data: '<p>Текст</p>', Charset: 'UTF-8' },
          },
        },
      },
      EmailTags: [{ Name: 'template', Value: 'order_placed' }],
      ConfigurationSetName: 'shop-transactional',
    });
  });

  async function fromName(name: string): Promise<string> {
    answer(200, { MessageId: 'ses-message' });
    await new SesEmailSender(client, undefined).send({
      ...message,
      from: { ...message.from, name },
    });
    const { FromEmailAddress } = sent.at(-1) as { FromEmailAddress: string };
    return FromEmailAddress.replace(' <no-reply@shop.example.ua>', '');
  }

  it('quotes a sender name in ASCII and leaves it readable', async () => {
    expect(await fromName('Shop, "Fabrics" Ltd')).toBe('"Shop, \\"Fabrics\\" Ltd"');
  });

  // Amazon: a name in Unicode "must" be MIME encoded words; RFC 2047 allows 75 characters each.
  it('cuts a long Ukrainian sender name into whole encoded words (#476 U6)', async () => {
    const name = `${'Тканини та фурнітура '.repeat(4)}€ 🧵`;
    const words = (await fromName(name)).split(' ');
    expect(words.length).toBeGreaterThan(2);
    const decoded = words.map((word) => {
      expect(word.length).toBeLessThanOrEqual(75);
      const [, base64 = ''] = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/.exec(word) ?? [];
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(base64, 'base64'));
    });
    expect(decoded.join('')).toBe(name);
  });

  it('leaves the configuration set out until there is one', async () => {
    answer(200, { MessageId: 'ses-message-2' });
    await new SesEmailSender(client, undefined).send({
      ...message,
      from: { ...message.from, name: null },
    });
    expect(sent[0]).toMatchObject({ FromEmailAddress: 'no-reply@shop.example.ua' });
    expect(sent[0]).not.toHaveProperty('ConfigurationSetName');
  });

  it.each([
    ['ThrottlingException', 400, true],
    ['TooManyRequestsException', 429, true],
    ['InternalFailure', 500, true],
    ['MessageRejected', 400, false],
    ['BadRequestException', 400, false],
    // The account, not this email (#476 U2): the same email goes through once it is fixed.
    ['MailFromDomainNotVerifiedException', 400, true],
    ['SendingPausedException', 400, true],
    ['AccountSuspendedException', 400, true],
    ['NotFoundException', 404, true],
    ['AccessDeniedException', 403, true],
    ['SomethingNewException', 500, true],
  ])('treats %s (HTTP %i) as retryable: %s, by its name', async (name, status, retryable) => {
    answer(status, { message: 'refused' }, name);
    await expect(new SesEmailSender(client, undefined).send(message)).rejects.toMatchObject({
      code: name,
      retryable,
    });
  });

  it("keeps SES's own text out of the error and what is logged of it (#476 U11)", async () => {
    answer(400, { message: 'Address olena@example.com is on no list' }, 'MessageRejected');
    const error: unknown = await new SesEmailSender(client, undefined).send(message).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const lines: string[] = [];
    pino({ serializers: { err: serializeError } }, { write: (line) => lines.push(line) }).error({
      err: error,
    });

    expect(error).toBeInstanceOf(EmailSendError);
    expect(inspect(error, { depth: null, showHidden: true })).not.toContain('olena');
    expect(lines.join('')).not.toContain('olena');
    // What is left to find it by.
    expect(lines.join('')).toContain('SES refused the email: MessageRejected (HTTP 400)');
  });

  it.each([
    'Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: shop.example.ua',
    'Account is paused',
    'Configuration set does not exist',
  ])('tries again later when "MessageRejected" is about the account: %s', async (text) => {
    answer(400, { message: text }, 'MessageRejected');
    await expect(new SesEmailSender(client, undefined).send(message)).rejects.toMatchObject({
      code: 'MessageRejected',
      retryable: true,
      // Says which problem, or the log would only name a refused message.
      message: expect.stringMatching(/not verified|account is paused|configuration set/i) as string,
    });
  });
});

describe('Mailpit sender (#263)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts to the send API in its own field names', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ID: 'mp-1' }));

    expect(await new MailpitEmailSender('http://127.0.0.1:8025').send(message)).toEqual({
      messageId: 'mp-1',
    });

    const [url, init] = spy.mock.calls[0] ?? [];
    expect(url).toBe('http://127.0.0.1:8025/api/v1/send');
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toEqual({
      From: { Email: 'no-reply@shop.example.ua', Name: 'Магазин, ТОВ' },
      ReplyTo: [{ Email: 'help@shop.example.ua' }],
      To: [{ Email: 'olena@example.com' }],
      Subject: 'Замовлення №1 прийнято',
      Text: 'Текст',
      HTML: '<p>Текст</p>',
      Tags: ['order_placed'],
    });
  });

  it('retries a busy or absent Mailpit, not a refused message', async () => {
    const sender = new MailpitEmailSender('http://127.0.0.1:8025');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(sender.send(message)).rejects.toMatchObject({ retryable: true });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(sender.send(message)).rejects.toMatchObject({ retryable: true });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 400 }));
    await expect(sender.send(message)).rejects.toMatchObject({ retryable: false });
  });
});
