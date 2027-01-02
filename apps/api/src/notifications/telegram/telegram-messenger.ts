import { Logger } from '@nestjs/common';
import { z } from 'zod';

import { StaffMessageError } from '../staff-messenger.js';
import type { StaffMessage, StaffMessenger } from '../staff-messenger.js';
import { callTelegram, TelegramError } from './telegram-api.js';
import type { TelegramOptions } from './telegram-api.js';

const BAD_REQUEST = 400;
const TOO_MANY_REQUESTS = 429;

/** Alerts to one Telegram group through the shop's bot (ADR 0057). */
export class TelegramMessenger implements StaffMessenger {
  private readonly logger = new Logger(TelegramMessenger.name);

  constructor(
    private readonly options: TelegramOptions,
    private chatId: number,
  ) {}

  async send(message: StaffMessage): Promise<void> {
    try {
      await this.sendWherever(message);
    } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      const { code, message: reason } = error;
      throw new StaffMessageError(reason, {
        retryable: code === null || code === TOO_MANY_REQUESTS || code < 400 || code >= 500,
        cause: error,
      });
    }
  }

  /** Follows the group to its new ID when it has become a supergroup, which changes the ID. */
  private async sendWherever(message: StaffMessage): Promise<void> {
    try {
      await this.sendWithLink(message);
    } catch (error) {
      if (!(error instanceof TelegramError) || error.movedTo === undefined) throw error;
      this.chatId = error.movedTo;
      this.logger.warn(
        { chatId: error.movedTo },
        'The staff group has a new ID: set TELEGRAM_STAFF_CHAT_ID to it',
      );
      await this.sendWithLink(message);
    }
  }

  /**
   * Telegram may refuse a button whose address it cannot use, such as `http://127.0.0.1` in
   * development. The alert matters more than its button, so it then goes out with the address as text.
   */
  private async sendWithLink({ text, link, silent }: StaffMessage): Promise<void> {
    if (link === null) {
      await this.post({ text, silent });
      return;
    }
    try {
      await this.post({ text, silent, button: link });
    } catch (error) {
      const refused =
        error instanceof TelegramError && error.code === BAD_REQUEST && error.movedTo === undefined;
      if (!refused) throw error;
      await this.post({ text: `${text}\n${link.url}`, silent });
    }
  }

  private async post(message: {
    text: string;
    silent: boolean;
    button?: { label: string; url: string };
  }): Promise<void> {
    const { text, silent, button } = message;
    await callTelegram(
      this.options,
      'sendMessage',
      {
        chat_id: this.chatId,
        text,
        disable_notification: silent,
        link_preview_options: { is_disabled: true },
        ...(button !== undefined && {
          reply_markup: { inline_keyboard: [[{ text: button.label, url: button.url }]] },
        }),
      },
      z.looseObject({ message_id: z.int() }),
    );
  }
}
