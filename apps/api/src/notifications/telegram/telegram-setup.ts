import { z } from 'zod';

import { callTelegram, TelegramError } from './telegram-api.js';
import type { TelegramOptions } from './telegram-api.js';
import { TelegramMessenger } from './telegram-messenger.js';
import { StaffMessageError } from '../staff-messenger.js';

export interface SetupIo {
  out(line: string): void;
  error(line: string): void;
}

export interface SetupOptions extends TelegramOptions {
  readonly chatId: number | undefined;
  readonly adminUrl: string | undefined;
}

const chatSchema = z.looseObject({ id: z.int(), type: z.string(), title: z.string().optional() });
const updatesSchema = z.array(
  z.looseObject({
    message: z.looseObject({ chat: chatSchema, migrate_to_chat_id: z.int().optional() }).optional(),
    my_chat_member: z
      .looseObject({ chat: chatSchema, new_chat_member: z.looseObject({ status: z.string() }) })
      .optional(),
  }),
);

/**
 * Helps to set up the staff's alerts (docs/runbooks/telegram-alerts.md): without an argument, finds
 * the groups the bot was added to and prints their IDs; with `--test`, sends an alert to the group
 * that is set. Returns the exit code. Never prints the token.
 */
export async function telegramSetup(
  args: readonly string[],
  io: SetupIo,
  options: SetupOptions,
): Promise<number> {
  const [argument, ...rest] = args;
  if (rest.length > 0 || (argument !== undefined && argument !== '--test')) {
    io.error('Use it without an argument to find the group, or with --test to send an alert.');
    return 2;
  }
  try {
    return argument === '--test' ? await sendTest(io, options) : await findGroups(io, options);
  } catch (error) {
    const refusal = error instanceof StaffMessageError ? error.cause : error;
    if (!(refusal instanceof TelegramError)) throw error;
    io.error(explain(refusal.code, refusal.message));
    return 1;
  }
}

async function findGroups(io: SetupIo, options: SetupOptions): Promise<number> {
  const bot = await callTelegram(options, 'getMe', {}, z.looseObject({ username: z.string() }));
  io.out(`The token works. The bot is @${bot.username}.`);
  const updates = await callTelegram(
    options,
    'getUpdates',
    { allowed_updates: ['message', 'my_chat_member'] },
    updatesSchema,
  );
  const groups = new Map<number, string>();
  for (const { message, my_chat_member: membership } of updates) {
    const chat = membership?.chat ?? message?.chat;
    if (chat === undefined || !['group', 'supergroup'].includes(chat.type)) continue;
    const gone =
      ['left', 'kicked'].includes(membership?.new_chat_member.status ?? '') ||
      message?.migrate_to_chat_id !== undefined;
    if (gone) groups.delete(chat.id);
    else groups.set(chat.id, chat.title ?? '');
    // A group that became a supergroup goes on under another ID.
    if (message?.migrate_to_chat_id !== undefined) {
      groups.set(message.migrate_to_chat_id, chat.title ?? '');
    }
  }
  if (groups.size === 0) {
    io.error(
      `Telegram knows of no group with the bot in the last 24 hours. Remove @${bot.username} from the staff group, add it again, and run this once more.`,
    );
    return 1;
  }
  for (const [id, title] of groups)
    io.out(`Group "${title}": TELEGRAM_STAFF_CHAT_ID=${String(id)}`);
  if (groups.size > 1) io.out('Take the one with only your staff in it.');
  return 0;
}

async function sendTest(io: SetupIo, options: SetupOptions): Promise<number> {
  const { chatId, adminUrl } = options;
  if (chatId === undefined) {
    io.error('TELEGRAM_STAFF_CHAT_ID is not set. Run this without --test first to find it.');
    return 1;
  }
  await new TelegramMessenger(options, chatId).send({
    text: 'Перевірка: сповіщення магазину приходять у цю групу.',
    link: adminUrl === undefined ? null : { label: 'Відкрити адмін-панель', url: adminUrl },
    silent: false,
  });
  io.out('Sent. Look at the group: the message must be there.');
  if (adminUrl === undefined) io.out('It has no button, because ADMIN_URL is not set.');
  return 0;
}

/** What went wrong and what to do about it. Telegram's own words follow, for a search. */
function explain(code: number | null, answer: string): string {
  const advice = (() => {
    switch (code) {
      case null:
        return 'Telegram could not be reached. Check the internet connection and try again.';
      case 401:
      case 404:
        return 'Telegram does not know this token. Copy it from @BotFather again into TELEGRAM_BOT_TOKEN.';
      case 400:
        return 'Telegram does not know this group. Run this without --test to find its ID.';
      case 403:
        return 'The bot is not in this group, or may not write there. Add it to the group again.';
      case 409:
        return 'Another program reads this bot’s messages. Make a bot only for this shop.';
      case 429:
        return 'Too many messages in a short time. Wait a minute and try again.';
      default:
        return 'Telegram has a problem. Try again in a few minutes.';
    }
  })();
  return `${advice}\n(${answer})`;
}
