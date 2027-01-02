import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

/**
 * A stand-in for Telegram's Bot API (#820, docs/vendor/telegram/bot-api.md), for development and
 * tests only. It keeps the messages in memory and shows them as plain text.
 */

const messageSchema = z.object({
  chat_id: z.int(),
  text: z.string().min(1).max(4_096),
  disable_notification: z.boolean().optional(),
  reply_markup: z
    .object({
      inline_keyboard: z.array(z.array(z.object({ text: z.string().min(1), url: z.url() }))),
    })
    .optional(),
});

export type FakeTelegramMessage = z.infer<typeof messageSchema>;

/** What the next calls answer instead, for tests; the first is used first. */
export interface FakeRefusal {
  readonly status: number;
  readonly description: string;
  readonly parameters?: { readonly migrate_to_chat_id?: number; readonly retry_after?: number };
}

export function createFakeTelegram({
  token = undefined as string | undefined,
  chatId = undefined as number | undefined,
  /** As the real one may: the docs do not say what it does with a button to this computer. */
  refusesLocalButtons = false,
  updates = [] as object[],
} = {}) {
  const messages: FakeTelegramMessage[] = [];
  const refusals: FakeRefusal[] = [];
  /** Every call's method, refused ones included. */
  const calls: string[] = [];

  function answer(method: string, body: unknown): { status: number; body: object } {
    const refusal = refusals.shift();
    if (refusal !== undefined) {
      const { status, description, parameters } = refusal;
      return refuse(status, description, parameters);
    }
    if (method === 'getMe') {
      return accept({ id: 1, is_bot: true, first_name: 'Shop', username: 'shop_alerts_bot' });
    }
    if (method === 'getUpdates') return accept(updates);
    if (method !== 'sendMessage') return refuse(404, 'Not Found');
    const message = messageSchema.safeParse(body);
    if (!message.success) return refuse(400, 'Bad Request: message is not valid');
    if (chatId !== undefined && message.data.chat_id !== chatId) {
      return refuse(400, 'Bad Request: chat not found');
    }
    const buttons = message.data.reply_markup?.inline_keyboard.flat() ?? [];
    const local = buttons.some(({ url }) => /^http:\/\/(127\.0\.0\.1|localhost)/.test(url));
    if (local && refusesLocalButtons) return refuse(400, 'Bad Request: the button URL is invalid');
    return accept({ message_id: messages.push(message.data) });
  }

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? '/', 'http://fake').pathname;
    const call = /^\/bot([^/]+)\/(\w+)$/.exec(path);
    if (request.method === 'POST' && call !== null) {
      const [, used = '', method = ''] = call;
      calls.push(method);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const given =
        token !== undefined && used !== token ? refuse(401, 'Unauthorized') : answer(method, body);
      response
        .writeHead(given.status, { 'content-type': 'application/json' })
        .end(JSON.stringify(given.body));
      return;
    }
    response.writeHead(path === '/' ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`Fake Telegram (development only)\n\n${messages.map(shown).join('\n\n')}\n`);
  };
  return { messages, refusals, calls, handler };
}

function accept(result: unknown) {
  return { status: 200, body: { ok: true, result } };
}

function refuse(status: number, description: string, parameters?: object) {
  return { status, body: { ok: false, error_code: status, description, parameters } };
}

function shown({ text, disable_notification: silent, reply_markup: markup }: FakeTelegramMessage) {
  const buttons = (markup?.inline_keyboard.flat() ?? []).map(
    (button) => `[${button.text}] ${button.url}`,
  );
  return [silent === true ? '(without a sound)' : '(with a sound)', text, ...buttons].join('\n');
}
