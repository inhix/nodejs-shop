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
   ```

3. Place a card order and start a payment (`POST /store/orders/{id}/payments`; the API docs
   at http://127.0.0.1:3000/docs can send both). The answer leads to the fake's payment page:
   - monobank: open `action.url`;
   - LiqPay: post `action.fields` to `action.action`, as the storefront does.

4. On the page, choose an outcome:
   - **success** or **failure**: the fake sends a correctly signed webhook to
     `PUBLIC_API_URL`, and the browser returns to the shop;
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

### Open questions about LiqPay (#177)

The docs leave these open; one real LiqPay payment answers them. Note the answers in
`docs/vendor/liqpay/checkout.md` and fix the client if one differs:

- **The callback's hash.** We accept SHA3-256 only (the sandbox refuses SHA-1 on requests).
  A `401 invalid_signature` on `/webhooks/liqpay` for a real callback means LiqPay signs
  callbacks differently.
- **`end_date`'s format.** Look at the stored `payload.end_date`: we accept milliseconds and
  `YYYY-MM-DD HH:mm:ss` UTC. Another format makes the callback `ignored` (`unreadable`).
- **The callback's content type** (expected `application/x-www-form-urlencoded`), and whether
  LiqPay retries when we do not answer 200 (stop the API briefly during a payment).
- **Callbacks for intermediate statuses** (`processing`, `*_verify`), or only final ones.
- **A monobank invoice after a declined card** (#198 Q3, L4): does its page still take another
  card? Pay once with a card that fails, then with one that works, on the same page. If it does
  not, reconciling declined attempts (ADR 0019) only costs a few status calls; nothing to change.
- **LiqPay date fields** (#198 L22): we read numbers and 10+ digit strings as milliseconds. Check
  that `create_date`/`end_date` are milliseconds, not seconds.
- **How several `paytypes` are written** (#181 Q4, L3). The docs list the values but no
  example with more than one. Try `card,apay,gpay` in the form's `data`: if the page offers
  exactly card, Apple Pay and Google Pay, add `paytypes` to `LiqpayProvider.createPayment`, so
  cash, invoice and instalment payments (statuses we do not model) cannot be chosen. Until
  then the shop's Checkout tab in the LiqPay cabinet decides: enable only those three there.
