# 0019. Card payments: provider interface, webhooks and reconciliation

- Status: Accepted
- Date: 2026-12-09

## Context

Card payments go through plata by mono (monobank acquiring) and LiqPay. We write both clients
ourselves from the official docs in `docs/vendor/monobank/acquiring.md` and
`docs/vendor/liqpay/checkout.md`; no third-party SDKs (CLAUDE.md). The rules that apply:
- payment status changes only from verified webhooks or the reconciliation job, never from the
  customer's redirect back;
- webhooks are verified on the raw body, deduplicated, checked for staleness, and handled fast,
  with no external calls;
- a customer payment is never retried automatically.

ADR 0011 left one question to this ADR: how a payment that succeeds on a cancelled order is
recorded and returned.

Facts from the vendor docs that shape the design:

- **monobank:**
  - sends **no webhook for `expired`**;
  - can deliver webhooks **out of order** ("the one with the larger `modifiedDate` is current");
  - makes **at most 3 attempts**;
  - signs with ECDSA (`X-Sign`) under a public key that can be cached;
  - can invalidate an unpaid invoice (`invoice/remove`).
- **LiqPay:**
  - signs `data` with SHA3-256 and a shared private key;
  - takes amounts in **decimal hryvnias**;
  - looks a payment up by **our `order_id` alone**;
  - opens its payment page through a **browser POST form**, not a URL.
- **Neither provider sends an event ID.**

Decisions already taken in #149: immediate charge (`debit`, no hold); the customer chooses the
provider for each attempt and may switch on a retry; an `Idempotency-Key` header on payment
creation; an extra or late payment is recorded and returned by the refund work in Phase 4.

## Decision

### Provider interface

Business code in the payments module depends on `PaymentProvider`. `MonobankProvider` and
`LiqpayProvider` implement it:

| Method | monobank | LiqPay |
|---|---|---|
| `createPayment(attempt)` returns a payment action | `invoice/create`, gives `{ kind: 'redirect', url: pageUrl }` | Signs `data` locally (no network call), gives `{ kind: 'form', action: '…/api/3/checkout', fields: { data, signature } }`. Sends `paytypes: card,apay,gpay,privat24`, so the page offers cards, card wallets and Privat24 (PrivatBank's app), never cash, invoices or instalments, whose statuses we do not model (#181 Q4; Privat24 added 2026-12-13) |
| `fetchStatus({ providerRef, expiresAt })` | `invoice/status` | `action: status` |
| `cancelUnpaid(providerRef)` | `invoice/remove` | No-op; the checkout expires through `expired_date` |
| `refund(payment, refundId)` (since #255, ADR 0022) | `invoice/cancel` with `extRef` = refund ID | `action: refund` |
| `verifyWebhook(signed, signature)` | ECDSA over SHA-256 of the raw body, `X-Sign` | SHA3-256 of `private_key + data + private_key` over the `data` field, constant-time comparison |

Every method returns provider-neutral values: amounts in kopiykas, currency `UAH`, our status
names, the provider's modification time, and a dedup key. Converting money stays inside each
client:
- monobank `ccy` `980` ⇄ `UAH`;
- LiqPay decimal strings ⇄ kopiykas, parsed exactly, never through floating point.

The storefront receives the payment action and either redirects or submits the form. It never
sees a key.

**Configuration.** `CARD_PAYMENT_PROVIDERS` (e.g. `monobank,liqpay`) lists the providers a
customer can choose for new attempts. Webhooks and reconciliation work for every provider with
credentials configured, so attempts already under way finish after a provider is disabled.
Config validation refuses to boot if an enabled provider lacks credentials. The API and the
worker must take their payment settings from one shared source: a worker without a provider's
credentials cannot reconcile its attempts, and logs each such attempt as an error every pass
(counted as `unreachable` in the pass summary, #185 J3). In production the app also refuses to boot
with a provider API host other than the official one (monobank's webhook signing key and
LiqPay's card form come from there), with LiqPay `sandbox_` keys, or with a `PUBLIC_API_URL` or
`STOREFRONT_URL` that is not a public `https` address (#185 J2).

### Statuses

`payments.status` keeps its values: `created | processing | succeeded | failed | expired`.

Allowed changes (`PAYMENT_STATUS_TRANSITIONS` in `src/payments/payment-status-rules.ts`, which
`applyUpdate` checks, and which a database trigger enforces for every write, migration 0051):
`created` → any other status; `processing` → `succeeded`, `failed`, `expired`; `failed` and
`expired` → `succeeded` only (money taken after all, #185 J4); `succeeded` → nothing (money goes
back as a refund, ADR 0022). Writing the same status again is always allowed.

| Ours | monobank | LiqPay |
|---|---|---|
| `processing` | `processing` | `processing`, `invoice_wait`, every `*_verify`, `wait_qr`, `wait_sender`; also `wait_accept` and `wait_secure` (logged as warnings for staff when reconciliation finds them; a webhook with them is recorded like any other) |
| `succeeded` | `success` | `success`; also `wait_compensation` (the customer has paid; the payout to the shop is a settlement matter, like any card payout) |
| `failed` | `failure` | `failure`, `error`, `try_again` (declined, the page still open for another try; found by reconciliation, as LiqPay sends no callback for it. A later success on the same page still lands, #149) |
| `expired` | `expired` (reconciliation only) | Not reported; treated as `expired` once our `expires_at` has passed and the status call shows no payment |
| none | `hold`, `created` | `prepared` (the page was opened, nothing paid yet: like monobank `created`, so it blocks no retry or COD, #181 Q5), `hold_wait`, `cash_wait`, `wait_card`, `wait_lc`, `wait_reserve`, subscriptions: recorded as `ignored` |

**`reversed` from either provider when we did not request a refund** (e.g. a refund made by hand
in the provider's merchant account): recorded, logged as an error for staff, order unchanged.
*Amended by #255:* it is recorded as a `manual` refund with its return receipt, and staff are
emailed; a `reversed` for our own refund confirms that refund (ADR 0022).

*Amended by #484 (X6) and #472 (T15), 2026-12-25:* **a `reversed` for a payment we never saw succeed**
(both messages lost, or the wrong way round) records both facts at once: the payment as succeeded
with `excess_reason` `order_not_payable`, and its `manual` refund. So both receipts are issued, the
attempt does not stay open for ever, a `success` arriving later is stale, and the order still waits
for a payment: nothing is shipped for money that went back. A `reversed` whose sum cannot be read, or
is not in hryvnias, is only logged, as before.

*Amended by #472 (T13), 2026-12-25:* **a partial refund** made in the cabinet is still not recorded
(refunds are always full), but staff get an email for each part (`payment.partly_refunded`). It is
seen in monobank's `cancelList` or `finalAmount`, and in LiqPay's `refund_amount`. What each provider
really sends for a part is known from its documents only.

A failed payment is not an order transition (ADR 0011). The order stays `pending_payment`, and
the customer can retry with either provider or switch to COD.

### Payment attempt

`POST /store/orders/{id}/payments` with `{ provider }` and an `Idempotency-Key`. The customer is
waiting, so the provider is called directly. A repeat of an `Idempotency-Key` already used for
this order is answered first, before any check below, so a customer retrying a request whose
answer was lost gets the same page even if the order changed since (#185 J19):

1. **Check.** The caller may read the order (ADR 0013). The order is `pending_payment`, the
   provider is enabled, and `payment_due_at` is at least 15 minutes away, so the page, which
   closes 5 minutes before it, stays open at least 10 (#226); otherwise 409
   `payment_window_closing`. An order
   has at most 10 card attempts that reached a payment page (409 `too_many_attempts`, #181 G11,
   #198 L10): each costs calls on the shop's provider credentials; a provider failure does not
   count. The same `Idempotency-Key` with another provider answers 422 `idempotency_key_reused`.
2. **Retire the previous attempt and insert the new one**, in one transaction under the
   per-order payment lock. An attempt still `created` is marked `failed` (`replaced`). An
   attempt in `processing` blocks a new one (409 `payment_in_progress`), because the customer
   may be on its 3DS page right now. The open card attempts are locked (`FOR UPDATE`), so a
   webhook still committing is waited for: a payment that just succeeded is never overwritten,
   and one that just became `processing` refuses. A COD order's payment row is never retired.
   The order must still be `pending_payment` once retiring is done: a cancel, a switch to COD,
   the expiry job or a payment may have committed since step 1 (#181). Then the `payments` row
   is inserted (`created`, no provider reference yet, the idempotency key,
   `expires_at = payment_due_at − 5 min`) and the transaction commits.
3. **Remove the retired invoice** with its provider's `cancelUnpaid`, after that commit, in the
   queued job `payments.remove_retired_invoice`, which consumes the retired attempt's
   `payment.failed` (#228). No outside call happens under the lock, and the customer never waits
   for it. The job retries while the provider does not answer (network, 5xx, 429); a refusal is
   only logged: the invoice expires on its own, and reconciliation still asks about it (see
   below).
4. **Call the provider** with our payment ID as monobank `reference` / LiqPay `order_id`, the
   validity up to `expires_at`, and webhook and return URLs. Timeout 10 s.
5. **Store** the provider reference and the payment action, then return the action. If the
   attempt was retired while the provider answered (a newer attempt, a cancel, a switch to COD),
   the customer gets 409 `attempt_retired` instead of its page, and the removal job, which
   retries while such an attempt is under 30 s old and has no reference yet, removes its invoice
   (#228).

If the provider call fails, the attempt is marked `failed` (`provider_unavailable`), unless it was
retired meanwhile and keeps that reason, and the customer gets 503 Problem Details with
`Retry-After`. They can try again or choose the other provider. Nothing
retries on their behalf.

If we crash between steps 4 and 5, an invoice exists that nobody was shown. It cannot be paid and
simply expires. The opposite order (provider first, row second) could leave a paid invoice with
no row.

The same `Idempotency-Key` returns the stored action instead of a second invoice. A repeat
while the first request may still wait for the provider (30 s from the attempt's start, the
10 s timeout plus margin) answers 409 `payment_in_progress`; after that the request is gone (a
crash or a deploy), no page will come, and the repeat answers 503 like a provider failure (#226).
A repeat of a retired attempt answers 409 `attempt_retired`; a repeat of an attempt the provider failed
answers 503 again. A new try after a failure needs a new key (#181, #185).

### Webhooks

`POST /webhooks/monobank` and `POST /webhooks/liqpay` are public routes (no session) that read
the raw body. They verify the signature first, then do the rest in one transaction:

1. **Verify** the signature on the raw bytes. If it fails: 401, nothing stored, logged as a
   warning. LiqPay's callback must also carry our `public_key`.
2. **Parse** the verified payload with Zod. If a verified payload does not parse: stored as
   `ignored`, logged as an error, 200. A retry would not fix it.
3. **Deduplicate.** Insert into `payment_events` with the dedup key, `UNIQUE (provider,
   dedup_key)`. On conflict: 200, nothing else.
   - monobank: `invoiceId:status:modifiedDate`; a partial refund adds `:partly:<sum>`, for LiqPay too
   - LiqPay: `payment_id:status:end_date`, falling back to `order_id` when `payment_id` is
     missing and to `create_date` when `end_date` is (the format of `end_date` is confirmed in
     the sandbox, #149). An expiry found by reconciliation uses `<order_id>:expired`.
   - A verified body that does not parse: `unreadable:<sha256 of the body>`, so a retry of the
     same body is still a repeat.
4. **Match** the payment by provider reference (monobank) or our payment ID (LiqPay `order_id`).
   Unknown: `ignored`, 200.
5. **Ignore stale updates.** If the provider's modification time is older than
   `payments.provider_modified_at`, the event is `stale`: 200, no change. With the same time
   (monobank's are to the second) it applies only when its status is later in the lifecycle
   (`created` < `processing` < `failed`/`expired` < `succeeded`), so `processing` and `success`
   in one second still end as succeeded (#181 G3), and so does a decline and a success in one
   second (#226). A `failed` or `expired` payment changes only
   to `succeeded` (money taken is always recorded); any other update for it is `ignored`
   (#185 J4). For the same reason a first success is never stale, whatever its time (#484 X2):
   LiqPay may date one before the decline or expiry already recorded. Reconciliation calls a
   LiqPay page that nobody opened expired only two minutes after it closes.
   *Amended by #484 (X5), 2026-12-25:* a `succeeded` update first takes the order's advisory lock, the
   one a new attempt, a cancel, a switch to COD and the expiry job take. Before, a page could be handed
   out while the success of an earlier, declined attempt was just being saved: neither saw the other,
   and the customer could pay twice. The new attempt now waits and is told the order is paid.
6. **Apply.** Update the payment's status and `provider_modified_at`. For `succeeded`:
   - check the amount and currency against the payment. *Amended by #423 (M15), 2026-12-25:* with
     another amount the payment is excess, and `payments.amount` becomes the sum really taken, so
     that sum is refunded and compared with the provider's lists. Its receipt cannot match the
     order's lines, so staff issue it by hand (`total_mismatch`). A sum in another currency, or an
     unreadable one, leaves the order's amount: we offer hryvnias only, so this needs a person anyway;
   - apply `payment_succeeded` to the order through the orders service, compare-and-set, in the
     same transaction;
   - on the first success, set `settled_at` to the provider's time of it (#185 J5). The database
     holds the payment shapes the code relies on as CHECKs (a card attempt has its key and
     deadline, a COD row neither; a payment page implies an invoice; only a succeeded payment is
     settled; one COD payment per order; one counted payment per order, i.e. succeeded without an
     `excess_reason`, written together with its status), so a bug surfaces as a constraint error
     (#185 J16);
   - when that pays the order, close the order's other `created` attempts (`failed`, reason
     `order_paid`), locked before the order row. Their invoices are removed after commit by the
     job `payments.remove_retired_invoice`, which consumes their `payment.failed` (#198 L2,
     #228). One in
     `processing` is left alone: the customer may be on its 3-D Secure page.
7. **Write outbox events** (`payment.succeeded`, `payment.failed`, `payment.excess`) and answer
   200.

No external call happens anywhere in this path. Stored payloads keep only listed fields, for both
providers (#198 L11); a body that does not parse is stored as `{ "unreadable": true }`, never
its content, so card and personal fields (monobank `paymentInfo`, `walletData`; LiqPay
`sender_*`, `ip`, `card_token`) and anything a provider adds later stay out. A monobank update
without `modifiedDate` (not required by its docs) uses `createdDate`, then the time received
(#198 L5). Signatures,
tokens and keys are never logged.

**monobank public key.** Fetched when the API starts (without holding up startup; a failure
only logs) and otherwise on first use, then cached in memory. When verification fails, the
key is fetched again (at most once a minute per process) and verification retried once. This is
what monobank's docs recommend. Accepted limit (#198 Q7): a forged `X-Sign` also uses that
allowance, so during a real key rotation genuine webhooks can be refused for up to a minute;
monobank retries them, and reconciliation finds the payment either way.

### Reconciliation

A job in the `payments` queue runs every 5 minutes. It checks every card attempt that has been
`created` or `processing` for more than 2 minutes, through `fetchStatus`, paging through all of
them, so attempts whose check always fails cannot hide newer ones (#181 G5). It also checks
every `failed` attempt that has a provider reference, until 10 minutes after its `expires_at`:
retired ones (`replaced`, `order_cancelled`, `switched_to_cod`, `order_paid`), because removing
an invoice is best effort and LiqPay cannot remove one, so the customer may still pay an old page
(#181 G2); and declined ones, because the customer may try another card on the same page
(#198 L4; whether monobank allows that is a sandbox question). It feeds the result
into the **same code path as a webhook** (steps 2 to 7, with the same dedup key formula), so a
later webhook for the same change is a harmless duplicate.

- Attempts on **cancelled** orders are still checked until the provider reports a final status.
  That is how a late payment whose webhook was lost is still found.
- It is the **only** way we learn that a monobank invoice expired.
- A provider outage only delays the next run. The job retries the status query, never the
  payment.
- A pass stops starting checks after 60 seconds (each can take the provider's 10 s timeout,
  and a deploy stops the worker after at most 120 s); the next pass continues after the last
  attempt checked, so a hanging provider cannot starve the newer ones (#228).
- An attempt still open an hour after its `expires_at` has no final status from its provider:
  it is logged as an error on every pass, for staff to look at, and never changed automatically
  (#228).

*Amended by #472 (T8), 2026-12-25:* paid payments are asked about too, by a job of its own, only to
find refunds made in the provider's cabinet: see "Lost webhooks of outside refunds" in ADR 0022.

### Extra and late payments

A payment that succeeds but cannot pay its order stays `succeeded`, because the money really was
taken, and gets `excess_reason`:

| `excess_reason` | When |
|---|---|
| `duplicate` | The order is already `paid` (the customer paid at both providers) |
| `order_not_payable` | The order is no longer `pending_payment` (cancelled by expiry or by the customer), or the amount or currency does not match the order |

The order is not changed: ADR 0011's machine rejects `payment_succeeded` there. A
`payment.excess` outbox event alerts staff. The money is returned by the refund work in Phase 4
(#150), automatically: returning money we should not hold is not a retry of a customer payment.

This settles ADR 0011's open question, with one caveat. Whether such a payment needs a sale
receipt and a return receipt is a question for the accountant, listed in #150.

### Data changes (made in PR 3j)

- `payments`:
  - add `idempotency_key` (unique), `excess_reason` (CHECK, nullable), `expires_at`,
    `payment_action` (jsonb);
  - `provider_ref` is nullable until the provider answers, with `UNIQUE (provider,
    provider_ref)` as before;
  - **drop** the planned partial unique index "one `succeeded` payment per order". It would make
    the insert or update fail for a real second payment, and that money would go unrecorded.
- `payment_events.outcome`: `applied | stale | ignored`, as planned.

## Consequences

- Duplicate, out-of-order and lost webhooks are all harmless. Duplicates stop at the unique key,
  out-of-order ones at the modification time, lost ones are found by reconciliation.
- A customer who pays twice, or pays after expiry, is never charged without a record. Until the
  Phase 4 staff alert (#150), staff see it only as an error log line; the money goes back in
  Phase 4.
- A customer may wait up to about 7 minutes longer to see "paid" if a webhook is lost: an
  attempt is checked once it is 2 minutes old, on a pass every 5 minutes.
- Adding a third provider means one class implementing `PaymentProvider`, one webhook route and
  its docs in `docs/vendor/`.
- The LiqPay sandbox run (2026-12-12, #149) answered the two unknowns left open here: `end_date`
  is milliseconds since the epoch, and callbacks are signed with SHA3-256. The monobank run's
  open questions are in `docs/runbooks/payment-sandbox.md`.
- Revisit `debit` if the shop ever needs to confirm stock or fraud after the customer pays;
  that is what holds are for.

## Alternatives considered

- **Hold, then capture (`paymentType: hold`, LiqPay `hold`):** lets the shop cancel without a
  refund. Rejected for now: stock is reserved before payment, so there is nothing left to
  confirm, and a hold adds a capture step and a 9-day expiry.
- **One provider chosen by configuration:** simpler, but the owner chose to let the customer pick
  (#149, decision 8).
- **A `refund_required` payment status:** mixes what the provider did (took the money) with
  what we must do (return it), and every status consumer would have to know it means "paid".
- **Calling the provider before inserting the row:** saves an update, but a crash can leave a
  paid invoice with no record.
- **Trusting the redirect back from the payment page:** the customer controls it, and CLAUDE.md
  forbids it.
- **Reconciliation only, no webhooks:** simpler, but every payment would take up to 5 minutes to
  confirm.
- **Third-party SDKs (`liqpay` on npm, community monobank clients):** forbidden by CLAUDE.md.
  LiqPay's own samples also still show the outdated SHA-1 signature.

## Amendments

### What checkout offers, and no card orders without a provider (2026-12-20, #310)

- **`GET /store/checkout/options`** answers `{ cardProviders, cashOnDelivery }` for the
  storefront's payment choice. `cardProviders` are the providers a new attempt could use now
  (`PaymentsService.offeredProviders()`: in `CARD_PAYMENT_PROVIDERS`, with credentials, and with
  `PUBLIC_API_URL` and `STOREFRONT_URL`), in the configured order, so the shop decides which is
  listed first. `cashOnDelivery` is always `true` for now; per-customer refusals (`cod_unavailable`,
  `cod_limit`, lockers) still come from checkout. The answer is the same for everyone and sets
  no `Cache-Control`; the storefront caches it for five minutes (ADR 0008, Amendments).
- **Checkout refuses a card order while no provider is offered:** 409
  `card_payments_unavailable`, after the repeat check (a retried checkout still gets its order)
  and before any rate-limit slot, lock or reservation. Before this, such an order held its stock
  for 30 minutes and every payment attempt answered `provider_not_enabled`.
- **The return URL** follows the order's language: `/en/orders/{id}` for an English order
  (ADR 0025, Amendments).
- **The return URL carries `?from=bank`** (#334): the order page then re-checks the order for up
  to a minute, its actions hidden, while the provider's confirmation is on its way. It is only a
  hint to wait; the payment's outcome still comes from the provider alone.
