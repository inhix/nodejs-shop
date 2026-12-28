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

The stand-in looks things up in the shop when asked exactly like this: "Замовлення 100018",
"Це замовлення" (on an order's page), "Товар: льон", "Що потребує уваги?", "Що закінчується?". In the Russian
admin it reads out the Russian guide; these look-ups it still understands only in Ukrainian.

Product texts: open a product; the buttons are under both descriptions. The stand-in only puts the
form's words together, so it shows how the buttons work, not how good a text is.

To try requests to the developer too (ADR 0039), also start a stand-in for GitHub, on
`http://127.0.0.1:3012` (`FAKE_GITHUB_PORT` changes it), and give the shop its address:

```sh
pnpm --filter @shop/api fake:github
GITHUB_API_URL=http://127.0.0.1:3012 REQUESTS_GITHUB_REPOSITORY=demo/requests REQUESTS_GITHUB_TOKEN=fake \
ANTHROPIC_API_URL=http://127.0.0.1:3011 ANTHROPIC_API_KEY=fake pnpm dev
```

Sign in as an administrator and write a message that begins with "Ідея:" or "Проблема:". The sent
requests are at http://127.0.0.1:3012 until the stand-in stops.

## Turn on the real one

1. Create an account at https://platform.claude.com. A Claude subscription does not work here:
   Anthropic does not allow its login in an app for other people.
2. In the Console, add credit and set a monthly spend limit ($20, decided in #549).
3. Create an API key. Never send it to anyone or put it in a chat.
4. Put it in `.env` as `ANTHROPIC_API_KEY=…` (in production: the secret store) and restart the API.
   Leave `ANTHROPIC_API_URL` unset.
5. Ask it a few questions whose answers you know, before telling staff about it. Also let it write,
   shorten and translate a few descriptions: is the Ukrainian natural, and is nothing made up? Then ask it a
   few questions with the admin in Russian.

## Turn on requests to the developer

1. Choose the repository. Everyone who can read it can read the requests, so for a real shop take a
   private one. Create the labels `staff-idea` and `staff-problem` in it.
2. On GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens. Choose
   "Only select repositories" with that one repository, and the permission Issues: write. Nothing else.
3. Put `REQUESTS_GITHUB_REPOSITORY=owner/name` and `REQUESTS_GITHUB_TOKEN=…` in `.env` (in
   production: the secret store) and restart the API. If the token has an expiry date, note it.
4. Send one request from the chat and look at the issue, then close it.

"Запит не надіслано": look for `Request not sent` in the API's log. 401 means the token expired or
was deleted, 403 or 404 that it does not cover this repository, 410 that its issues are turned off.
Who sent a request is in the audit log (`developer_request.sent`).

## If it stops answering

- "Помічник зараз не відповідає": look for `Claude did not answer` in the API's log.
  - 400 `invalid_request_error`: most likely the monthly limit was reached. Raise it in the Console,
    or wait for the next month.
  - 401: the key was deleted or is wrong.
  - 429 or 529: Anthropic is busy; it passes.
- "За останню годину було забагато запитань": 30 an hour for each person (ADR 0014).
- A wrong answer about how to do something: fix the guide's text first. About an order or a product:
  compare it with that page. The helper sees only what `order-facts.ts` and `shop-lookups.ts` write.
- A product text that reads badly or adds facts: change the rules in `product-text-prompt.ts`.
- "Could not be looked up": look for `A lookup of the helper failed` in the API's log.

What it costs is in the log line `Claude answered`: token counts for each call, never the texts.
