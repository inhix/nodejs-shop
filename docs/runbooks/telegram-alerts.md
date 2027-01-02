# Alerts in the staff's Telegram group

When a customer writes to the shop, the staff's group gets a short alert with a button that opens the request in
the admin. Ten minutes later, in opening hours, there is one reminder if nobody has taken it, in the group and
by email. Decision: ADR 0057.

The bot only tells. Nobody can answer customers from Telegram, and the alerts never hold a customer's name,
contacts or words. Without a bot everything else works, and the emails are sent anyway.

## The settings

| Setting | What it is |
|---|---|
| `TELEGRAM_BOT_TOKEN` | **Secret.** From @BotFather |
| `TELEGRAM_STAFF_CHAT_ID` | The group's ID, a negative number |
| `ADMIN_URL` | The admin's address, for the button. Without it, alerts have no button |

They are for the worker. In development they go into `.env`, in production into the environment (the token into the
secret store). Empty means off. With the token alone the shop starts, writes a warning to the worker's log and
sends no alerts.

## Set it up

1. In Telegram, open **@BotFather** (with the blue tick) and send `/newbot`. Give it a name and a username that
   ends in `bot`. Use a bot only for this shop.
2. BotFather answers with a token like `123456:ABC…`. Put it into `TELEGRAM_BOT_TOKEN`. Whoever has it can
   write as your bot: never send it to anyone, also not into a chat with an assistant.
3. Create a **private group** with only your staff in it, and add the bot to it as a normal member. It needs no
   admin rights.
4. Within 24 hours, find the group's ID:

   ```sh
   pnpm --filter @shop/api telegram:setup
   ```

   It prints a line like `TELEGRAM_STAFF_CHAT_ID=-1001234567890`. Put that into the settings.
5. Send a test alert and look at the group:

   ```sh
   pnpm --filter @shop/api telegram:setup --test
   ```

6. Close the bot for other groups: send `/setjoingroups` to @BotFather, choose the bot, then **Disable**. Do it
   only now, because after it the bot cannot be added to a group.
7. Restart the worker (`pnpm dev` starts it too).

In the API's image the command is `node dist/notifications/telegram/telegram-setup.main.js`, with `--test` for the
test alert.

Whoever leaves the shop must also be removed from the group.

## On your own computer

If `ADMIN_URL` is `http://127.0.0.1:3002`, the button can only work on this computer, not on a phone. Telegram may
also refuse such a button; the alert then arrives without it, with the address as text.

To try alerts without a bot, start a stand-in for Telegram on `http://127.0.0.1:3014` (`FAKE_TELEGRAM_PORT`
changes it) and point the shop at it. Given before the command these win over `.env`:

```sh
pnpm --filter @shop/api fake:telegram
TELEGRAM_API_URL=http://127.0.0.1:3014 TELEGRAM_BOT_TOKEN=1:fake TELEGRAM_STAFF_CHAT_ID=-1 \
ADMIN_URL=http://127.0.0.1:3002 pnpm dev
```

Send a message from the shop's contacts page. The alerts are at http://127.0.0.1:3014 until the stand-in stops.

## If no alerts come

Run `telegram:setup --test`: it says what is wrong. In the worker's log:

- `Telegram alerts are off: TELEGRAM_STAFF_CHAT_ID is not set`: step 4 is missing.
- `Alert to the staff group refused`: 401 means the token is wrong or was replaced, 403 that the bot was removed
  from the group, 400 that the group's ID is wrong. Such an alert is not sent again; the reminder by email is.
- `The staff group has a new ID`: Telegram gave the group another ID, which happens when a group grows into a
  "supergroup". Alerts go on until the worker restarts; put the ID from that line into the settings.

If the token got out: `/revoke` in @BotFather, then the new one into the settings.

An alert without a sound came while the shop was closed. The opening hours are in the admin under «Налаштування».
