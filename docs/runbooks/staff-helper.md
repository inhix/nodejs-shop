# The staff's helper («Помічник»)

A chat in the admin that explains how to do things, from the staff guide (`packages/staff-guide`).
Decision: ADR 0038. It is off until the API has a key; everything else works without it.

## Try it without a key

A stand-in for Claude reads the guide out. It understands nothing, costs nothing, and nothing leaves
this machine.

1. Start it; it listens on `http://127.0.0.1:3011` (`FAKE_CLAUDE_PORT` changes it):

   ```sh
   pnpm --filter @shop/api fake:claude
   ```

2. Start the shop pointed at it. Given before the command these win over `.env`:

   ```sh
   ANTHROPIC_API_URL=http://127.0.0.1:3011 ANTHROPIC_API_KEY=fake pnpm dev
   ```

3. Open the admin and press «Помічник» at the bottom right.

## Turn on the real one

1. Create an account at https://platform.claude.com. A Claude subscription does not work here:
   Anthropic does not allow its login in an app for other people.
2. In the Console, add credit and set a monthly spend limit ($20, decided in #549).
3. Create an API key. Never send it to anyone or put it in a chat.
4. Put it in `.env` as `ANTHROPIC_API_KEY=…` (in production: the secret store) and restart the API.
   Leave `ANTHROPIC_API_URL` unset.
5. Ask it a few questions whose answers you know, before telling staff about it.

## If it stops answering

- "Помічник зараз не відповідає": look for `Claude did not answer` in the API's log.
  - 400 `invalid_request_error`: most likely the monthly limit was reached. Raise it in the Console,
    or wait for the next month.
  - 401: the key was deleted or is wrong.
  - 429 or 529: Anthropic is busy; it passes.
- "За останню годину було забагато запитань": 30 an hour for each person (ADR 0014).
- A wrong answer: fix the guide's text first. The helper knows nothing else.

What it costs is in the log line `Claude answered`: token counts for each call, never the texts.
