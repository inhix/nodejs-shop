# Telegram: Bot API

Sources, read on 2027-01-02: https://core.telegram.org/bots/api (Bot API 10.5),
https://core.telegram.org/bots/features (settings in @BotFather, privacy mode) and
https://core.telegram.org/bots/faq (limits). Short quotes below are verbatim.

Used by `apps/api/src/notifications/telegram/` (ADR 0057). The shop only sends; it never reads what people
write to the bot, except in the setup command.

## Calls

- `https://api.telegram.org/bot<token>/METHOD_NAME`, here always `POST` with a JSON body. **The token is part
  of the address**, so an address is never logged.
- The answer is JSON with `ok`. If true, the result is in `result`. Otherwise `description` explains the error, and
  there is an `error_code`, of which the docs say "its contents are subject to change in the future". Some errors also
  have `parameters`.
- `parameters.migrate_to_chat_id`: "The group has been migrated to a supergroup with the specified
  identifier." The old ID stops working.
- `parameters.retry_after`: "In case of exceeding flood control, the number of seconds left to wait before
  the request can be repeated".

## sendMessage

| Field | Here |
|---|---|
| `chat_id` | The group's ID: a negative number, at most 52 significant bits |
| `text` | "1-4096 characters after entities parsing". No `parse_mode`, so nothing in it is markup |
| `link_preview_options` | `{"is_disabled": true}` |
| `disable_notification` | "Sends the message silently. Users will receive a notification with no sound." |
| `reply_markup` | `{"inline_keyboard": [[{"text": …, "url": …}]]}` |

A button's `url`: "HTTP or tg:// URL to be opened when the button is pressed."

## Finding the group's ID

- `getMe`: "A simple method for testing your bot's authentication token." The result has `username`.
- `getUpdates`: what happened to the bot. Updates "will not be kept longer than 24 hours". It "will not work if
  an outgoing webhook is set up"; the shop sets none.
- `my_chat_member`: "The bot's chat member status was updated in a chat", so also when it is added to a group or
  removed. It has `chat` (`id`, `type`, `title`) and `new_chat_member.status`.
- By default bots in groups are in privacy mode and see only commands, replies to them and service messages. That is
  enough here, and it means that the bot does not see what staff write to each other.

## Limits

- "In a single chat, avoid sending more than one message per second."
- "In a group, bots are not be able to send more than 20 messages per minute."
- Above that: 429.

## Unclear in the docs

- **A button that leads to this computer** (`http://127.0.0.1:3002`, `http://localhost:3002`). The docs only say
  "HTTP or tg:// URL". If Telegram answers 400, the alert is sent again without the button, with the address as
  text. Not tried against the real Telegram yet.
- The texts of the errors are not documented, so the code looks only at the status.
- There is no idempotency key: if an answer is lost, the repeated message arrives twice.
