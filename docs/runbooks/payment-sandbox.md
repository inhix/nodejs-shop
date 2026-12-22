# Try card payments locally

Card payments are confirmed only by the provider's signed webhook (ADR 0019), so trying them
needs something that can send one. There are two ways:

- **Fake providers** (no accounts, no internet): a local stand-in for monobank and LiqPay.
  Use it for everyday development.
- **The real sandboxes** (test tokens, a public URL): monobank's test environment and LiqPay's
  `sandbox_` keys. Use it to check our clients against the real APIs, at least before a
  provider is enabled in production.

Neither moves real money. Never put live keys in a local `.env`.

## Fake providers

1. Start them; they listen on `http://127.0.0.1:3009` (`FAKE_PAYMENTS_PORT` changes it):

   ```sh
   pnpm --filter @shop/api fake:payments
   ```

2. Point the API at them in the root `.env`, then restart `pnpm dev`:

   ```sh
   CARD_PAYMENT_PROVIDERS=monobank,liqpay
   MONOBANK_TOKEN=fake
   MONOBANK_API_URL=http://127.0.0.1:3009/monobank
   LIQPAY_API_URL=http://127.0.0.1:3009/liqpay
   # Any pair works with the fake; the fake reads the same two values to sign callbacks.
   LIQPAY_PUBLIC_KEY=sandbox_local
   LIQPAY_PRIVATE_KEY=sandbox_local_private
   PUBLIC_API_URL=http://127.0.0.1:3000
   # The storefront posts LiqPay's form to the fake, so its pages must allow that origin (#328):
   PAYMENT_FORM_ORIGINS=http://127.0.0.1:3009
   ```

3. Place a card order and start a payment (`POST /store/orders/{id}/payments`; the API docs
   at http://127.0.0.1:3000/docs can send both). The answer leads to the fake's payment page:
   - monobank: open `action.url`;
   - LiqPay: post `action.fields` to `action.action`, as the storefront does.

4. On the page, choose an outcome:
   - **success**: the fake sends a correctly signed webhook to `PUBLIC_API_URL`, and the
     browser returns to the shop;
   - **failure**: monobank sends a signed `failure` webhook. LiqPay, as in its sandbox, sends
     none: the payment becomes `try_again` (`err_code: limit`), reconciliation finds it (once
     the attempt is 2 minutes old), and the page stays open, so **success** on it afterwards
     still pays the order (#234);
   - **processing**: as when the customer is on the bank's 3-D Secure page;
   - **expired**: as with the real providers, no webhook is sent. Reconciliation, in the
     worker `pnpm dev` already runs, finds it: for monobank at its next pass once the attempt
     is 2 minutes old (passes run every 5 minutes, so up to about 7); for LiqPay only after the
     attempt's `expires_at`, because LiqPay reports an unpaid page as unknown, not expired.

   Scripts can skip the page: `curl -X POST '<page URL>?outcome=success'`.

The fake keeps everything in memory: restarting it forgets its invoices, and their webhooks
can no longer be sent.

Like the real monobank (#198 L21), the fake gives times in whole seconds, keeps a decline's
`errCode` in `invoice/status`, and reports an unpaid invoice as `expired` once its `validity`
has passed. If the fake was started with `MONOBANK_TOKEN` set, it refuses any other `X-Token`
with 403, so a wrong token shows up here before the sandbox.

## The real sandboxes

You need:
- **monobank:** a test token from https://api.monobank.ua/ (its test cards pay with any Luhn-valid
  number);
- **LiqPay:** the `sandbox_` key pair of your LiqPay company (test cards in
  `docs/vendor/liqpay/checkout.md`, e.g. `4242 4242 4242 4242`);
- **a public URL for webhooks:** providers cannot reach `127.0.0.1`. A Cloudflare quick tunnel
  needs no account:

  ```sh
  brew install cloudflared
  cloudflared tunnel --url http://127.0.0.1:3000
  ```

  It prints an address like `https://<random-words>.trycloudflare.com`. Anyone who learns it
  can reach your local API while the tunnel runs: stop it (Ctrl-C) when you are done. The
  address changes every time.

Then in the root `.env`, and restart `pnpm dev` (it runs the worker too):

```sh
CARD_PAYMENT_PROVIDERS=monobank,liqpay
MONOBANK_TOKEN=<test token>
LIQPAY_PUBLIC_KEY=sandbox_...
LIQPAY_PRIVATE_KEY=sandbox_...
PUBLIC_API_URL=https://<random-words>.trycloudflare.com
# Remove MONOBANK_API_URL and LIQPAY_API_URL if they point at the fake providers.
```

Pay one order with each provider and check:
- the order becomes `paid`, and the payment `succeeded`;
- `payment_events` has the webhook as `applied`, with no personal or card data in `payload`;
- the API log shows no `401` on `/webhooks/...`.

### Open questions for the sandbox runs

Each needs a real sandbox payment to answer. Note the answer in the provider's file in
`docs/vendor/` and fix the client if it differs.

**monobank** (its run is still to come, #149):

- **The smallest `validity`.** A new page lives at least 10 minutes (ADR 0019, #226): check that
  `invoice/create` accepts `validity: 600`.
- **`invoice/remove` on an invoice that is paid or `processing`.** The removal job treats a 4xx as
  a refusal and stops (#228): check what monobank answers, and that the payment still lands.
- **Test webhooks:** whether the test environment sends them at all, which key signs them (the
  one `/api/merchant/pubkey` returns for the test token), and how often a webhook is retried
  when we do not answer 200 (stop the API briefly during a payment).
- **A page after a declined card** (#198 Q3, L4): does it take another card? Pay once with a card
  that fails, then with one that works, on the same page. If it does not, reconciling declined
  attempts (ADR 0019) only costs a few status calls; nothing to change.

**LiqPay:**

- **Callbacks for intermediate statuses** (`processing`, `*_verify`), or only final ones.
- **Whether LiqPay retries a callback** we do not answer with 200 (stop the API briefly).
- **A page opened but never paid, after its `expired_date`** (#228 V2): what the status call
  answers then. If it is anything but `payment_not_found` or a final status, the attempt stays
  open; reconciliation then logs it as stuck an hour after its page closed.
- **How several `paytypes` are written** (#181 Q4, L3). The API sends `card,apay,gpay,privat24`
  (`LIQPAY_PAYTYPES`): check that the page offers exactly card, Apple Pay, Google Pay and
  Privat24, and no cash, invoice or instalment payments (statuses we do not model).

### Answered by the LiqPay sandbox run (2026-12-12, #149)

- **Callback hash:** SHA3-256, the only one we accept.
- **Dates** (`create_date`, `end_date`): milliseconds since the epoch, as numbers.
- **Callback content type:** `application/x-www-form-urlencoded`, exactly `data` and `signature`.
- **A declined card** (`4000000000000002`): no callback; a status request answers `try_again`
  with `err_code: limit`, and the page stays open. The fake LiqPay does the same (#234).
