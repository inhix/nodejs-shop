import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeTelegram } from '../../dev/fake-telegram.js';
import { StaffMessageError } from '../staff-messenger.js';
import { TelegramMessenger } from './telegram-messenger.js';
import { telegramSetup } from './telegram-setup.js';

const TOKEN = '123456:secret-token';
const CHAT = -1001234567890;
const LINK = { label: 'Відкрити', url: 'https://admin.shop.example/requests/1' };
const servers: Server[] = [];

async function start(options: Parameters<typeof createFakeTelegram>[0] = {}) {
  const fake = createFakeTelegram({ token: TOKEN, chatId: CHAT, ...options });
  const server = createServer((request, response) => void fake.handler(request, response));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return { ...fake, baseUrl };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
});

describe('TelegramMessenger', () => {
  it('sends the text with a button and no preview of its address', async () => {
    const { baseUrl, messages } = await start();

    await new TelegramMessenger({ baseUrl, token: TOKEN }, CHAT).send({
      text: 'Нове повідомлення з сайту.',
      link: LINK,
      silent: true,
    });

    expect(messages).toEqual([
      {
        chat_id: CHAT,
        text: 'Нове повідомлення з сайту.',
        disable_notification: true,
        reply_markup: { inline_keyboard: [[{ text: 'Відкрити', url: LINK.url }]] },
      },
    ]);
  });

  it('sends the alert without the button when Telegram refuses one to this computer', async () => {
    const { baseUrl, messages, calls } = await start({ refusesLocalButtons: true });
    const url = 'http://127.0.0.1:3002/requests/1';

    await new TelegramMessenger({ baseUrl, token: TOKEN }, CHAT).send({
      text: 'Нове повідомлення з сайту.',
      link: { label: 'Відкрити', url },
      silent: false,
    });

    expect(calls).toHaveLength(2);
    expect(messages).toEqual([
      {
        chat_id: CHAT,
        text: `Нове повідомлення з сайту.\n${url}`,
        disable_notification: false,
      },
    ]);
  });

  it('follows a group that became a supergroup, and says so once', async () => {
    const { baseUrl, messages, refusals } = await start();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    refusals.push({
      status: 400,
      description: 'Bad Request: group chat was upgraded to a supergroup chat',
      parameters: { migrate_to_chat_id: CHAT },
    });
    const messenger = new TelegramMessenger({ baseUrl, token: TOKEN }, -42);

    await messenger.send({ text: 'a', link: LINK, silent: false });
    await messenger.send({ text: 'b', link: LINK, silent: false });

    expect(messages.map(({ text, reply_markup: markup }) => [text, markup !== undefined])).toEqual([
      ['a', true],
      ['b', true],
    ]);
    expect(warn.mock.calls).toEqual([
      [{ chatId: CHAT }, 'The staff group has a new ID: set TELEGRAM_STAFF_CHAT_ID to it'],
    ]);
  });

  it.each([
    [429, true],
    [500, true],
    [502, true],
    [401, false],
    [403, false],
  ])('after a %s, trying again is worth it: %s', async (status, retryable) => {
    const { baseUrl, refusals, messages } = await start();
    refusals.push({ status, description: 'refused' });

    await expect(
      new TelegramMessenger({ baseUrl, token: TOKEN }, CHAT).send({
        text: 'a',
        link: LINK,
        silent: false,
      }),
    ).rejects.toMatchObject({ name: 'StaffMessageError', retryable });
    expect(messages).toEqual([]);
  });

  it('never names the token in an error, also when nobody answers', async () => {
    const { baseUrl, refusals } = await start();
    refusals.push({ status: 401, description: 'Unauthorized' });
    for (const url of [baseUrl, 'http://127.0.0.1:1']) {
      const error: unknown = await new TelegramMessenger({ baseUrl: url, token: TOKEN }, CHAT)
        .send({ text: 'a', link: null, silent: false })
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(StaffMessageError);
      const { message, stack, cause } = error as Error;
      const all = [message, stack, String(cause), (cause as Error).stack, JSON.stringify(cause)];
      expect(all.join('\n')).not.toContain('secret-token');
      expect((cause as Error).cause).toBeUndefined();
    }
  });
});

describe('telegram:setup', () => {
  const group = (id: number, title: string) => ({ id, type: 'group', title });
  const joined = (chat: object, status = 'member') => ({
    update_id: 1,
    my_chat_member: { chat, new_chat_member: { status } },
  });

  async function run(
    args: string[],
    options: { baseUrl: string; token?: string; chatId?: number; adminUrl?: string },
  ) {
    const lines: string[] = [];
    const io = {
      out: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const code = await telegramSetup(args, io, {
      token: TOKEN,
      chatId: undefined,
      adminUrl: undefined,
      ...options,
    });
    const text = lines.join('\n');
    expect(text).not.toContain('secret-token');
    return { code, text };
  }

  it('prints the group the bot was added to, and not the one it left', async () => {
    const { baseUrl } = await start({
      updates: [
        joined(group(-1, 'Стара')),
        joined(group(-2, 'Магазин')),
        joined(group(-1, 'Стара'), 'left'),
        { update_id: 4, message: { chat: { id: 7, type: 'private' } } },
      ],
    });

    const { code, text } = await run([], { baseUrl });

    expect(code).toBe(0);
    expect(text).toContain('@shop_alerts_bot');
    expect(text).toContain('Group "Магазин": TELEGRAM_STAFF_CHAT_ID=-2');
    expect(text).not.toContain('Стара');
  });

  it('prints the new ID of a group that became a supergroup', async () => {
    const { baseUrl } = await start({
      updates: [
        joined(group(-2, 'Магазин')),
        { update_id: 2, message: { chat: group(-2, 'Магазин'), migrate_to_chat_id: CHAT } },
      ],
    });

    const { text } = await run([], { baseUrl });

    expect(text).toContain(`TELEGRAM_STAFF_CHAT_ID=${String(CHAT)}`);
    expect(text).not.toContain('=-2');
  });

  it('says what to do when the bot is in no group', async () => {
    const { baseUrl } = await start();
    const { code, text } = await run([], { baseUrl });
    expect(code).toBe(1);
    expect(text).toContain('add it again');
  });

  it('sends a test alert', async () => {
    const { baseUrl, messages } = await start();
    const adminUrl = 'https://admin.shop.example';

    expect((await run(['--test'], { baseUrl, chatId: CHAT, adminUrl })).code).toBe(0);

    expect(messages[0]?.reply_markup?.inline_keyboard[0]?.[0]?.url).toBe(adminUrl);
  });

  it.each([
    ['a wrong token', [], { token: '1:wrong' }, 'does not know this token'],
    ['no group set', ['--test'], {}, 'TELEGRAM_STAFF_CHAT_ID is not set'],
    ['a wrong group', ['--test'], { chatId: -5 }, 'does not know this group'],
    ['no connection', [], { baseUrl: 'http://127.0.0.1:1' }, 'could not be reached'],
  ])('explains %s in plain words', async (_case, args, options, words) => {
    const { baseUrl } = await start();
    const { code, text } = await run(args, { baseUrl, ...options });
    expect(code).toBe(1);
    expect(text).toContain(words);
  });

  it('refuses an argument it does not know', async () => {
    expect((await run(['--send'], { baseUrl: 'http://127.0.0.1:1' })).code).toBe(2);
  });
});
