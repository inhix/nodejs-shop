# 0021. Fiscal receipts with Checkbox

- Status: Accepted
- Date: 2026-12-15

## Context

Ukrainian law requires a fiscal receipt for every card payment and a return receipt for every
refund (CLAUDE.md, PROJECT_BRIEF §5). We issue them through Checkbox, a software cash register
(ПРРО) that signs each receipt and delivers it to the tax service (ДПС). We write our own client
from `docs/vendor/checkbox/api.md`. CLAUDE.md fixes the rules: receipts are a side effect, so they
go through the outbox and a queued, idempotent job with bounded retries; a failing Checkbox must
never block or lose an order.

Facts from the vendor doc that shape the design:

- A cashier signs in and gets a **token with no fixed lifetime**; the docs contradict themselves
  on whether new sign-ins revoke old tokens.
- Receipts are created inside an **open shift**. Opening and closing a shift are asynchronous
  (`CREATED` → `OPENED`, `CLOSING` → `CLOSED`); closing creates the Z-report and needs every
  transaction of the shift `DONE`. Checkbox recommends closing shifts from our side.
- **The receipt ID is ours**: a repeated create fails with `receipt.already_exists`.
- Receipts are asynchronous too: `CREATED` → `DONE` (or `ERROR`, `CANCELLED`).
- A return receipt uses the same endpoint with `is_return: true` per item and can link the sale
  with `related_receipt_id`.
- **At most 2 receipts per second** per register; above that, receipts are blocked for 5 s.
- **The 5-minute rule:** a receipt more than 5 minutes after the bank transaction must be created
  offline with `fiscal_date` = the transaction time. The wiki states it in the National Cashback
  section, so whether it applies to us is unclear.
- Test registers have `is_test` and a limit of 100 receipts a month; test receipts must never
  reach customers.
- Webhooks exist (HMAC-signed), but Checkbox deletes them after a day of errors.

Decisions already taken in #236: sale receipt when the payment succeeds, shift opened
automatically and closed nightly (6); no COD receipts in Phase 4, designed so they can be added;
the accountant questions stay open (7).

## Decision

### Module and table

The `fiscalization` module owns `fiscal_receipts`:

| Column | Notes |
|---|---|
| `id` | UUIDv7, also the Checkbox receipt `id` (our idempotency key) |
| `order_id` | The order |
| `kind` | `sale` \| `return` |
| `payment_id` | Sale receipts; unique |
| `refund_id` | Return receipts; unique |
| `status` | `pending` \| `issued` \| `failed` |
| `amount` | Kopiykas |
| `fiscal_code`, `tax_url`, `issued_at` | From Checkbox once `DONE` |
| `related_receipt_id` | On a return: the sale receipt |
| `recorded_at`, `recorded_by` | Issued by hand and recorded by staff (*added by #433 (R3)*, see the end) |

A `CHECK` requires exactly one of `payment_id` and `refund_id`, matching `kind`. Shift state is
not stored: the job asks Checkbox for the current shift.

### When receipts are issued

- **Sale:** a consumer of `payment.succeeded` in the `fiscalization` queue, for card payments
  (COD payments, marked succeeded on delivery, are skipped). A payment with an `excess_reason`
  (paid twice, or after the order was cancelled) writes `payment.excess` instead of
  `payment.succeeded` (ADR 0019), so it gets no receipt until the accountant answers the
  question in #236.
- **Return:** a consumer of `refund.succeeded`, linked to the sale receipt of the refunded
  payment. If the sale receipt was never issued, the return waits for it (job retry) rather than
  issuing a return for an unissued sale.
- **COD:** none in Phase 4 (decision 7). The table and job take `kind` and a payment reference, so
  a COD receipt type can be added without changing the flow.

### The receipt job

1. Insert the `fiscal_receipts` row if missing (`pending`, unique per payment or refund). If it is
   already `issued`, stop.
2. Load the order lines through `OrdersService` (name, SKU, unit price, quantity) and the amount
   through `PaymentsService`. Lines go to Checkbox as `code` = SKU, `price` in kopiykas,
   `quantity` × 1000; the order's discount as a receipt-level `DISCOUNT` of type `VALUE`. The sum
   of the receipt must equal the payment amount, or the job fails without calling Checkbox.
3. Make sure a shift is open (below).
4. `POST /receipts/sell` with our `id`. `receipt.already_exists` counts as success.
5. Poll `GET /receipts/{id}` with backoff until `DONE`, then store `fiscal_code`, `tax_url`,
   `issued_at` and set `issued`. On `ERROR` or `CANCELLED`, the job fails with the reason and the
   row stays `pending` for a staff decision. *Amended by #259:* the row becomes `failed`.

The customer's email address goes in `delivery.email`, so Checkbox emails the receipt; our own
order emails (ADR 0023) link to `tax_url`.

### Shifts

- **Opened on demand:** when the receipt job finds no open shift, it opens one and waits for
  `OPENED`. A distributed lock (`lock:checkbox-shift`, with TTL) stops two jobs opening two
  shifts.
- **Closed nightly:** `fiscalization.close_shift` at 23:45 Kyiv time waits until no receipt of the
  shift is unfinished, then closes it with an empty body (Checkbox builds the Z-report) and waits
  for `CLOSED`.
- **Token:** signed in once with the cashier's PIN and license key, cached in Redis
  (`checkbox:token`, TTL 7 days, so it is rotated weekly) and refreshed on
  `cashier.invalid_token`. The token is a credential: it is never logged. Every worker uses
  the cached token instead of signing in on start, because of the unclear revocation rule.

### Limits and retries

- The `fiscalization` queue runs with **concurrency 1**, so one register never sees more than
  2 receipts per second.
- Receipt jobs retry for longer than the default (ADR 0018 allows it): 12 attempts, 5 hours and
  41 minutes in total, because a receipt must eventually be issued. After that the job fails visibly.
  *Amended by #472 (T3), 2026-12-25:* this said 11 hours. An hourly job goes on after them for
  3 days, and staff get one alert every morning; see "Refusals and missing receipts" below.
- A Checkbox outage only delays receipts; orders, payments and emails go on.

### Open item: the 5-minute rule

Before 4i, Checkbox support and the accountant are asked whether the rule applies to internet
acquiring. If it does, 4i adds the offline path: request offline codes while online, switch to
offline for a late receipt, create it with `sell-offline` and `fiscal_date` = the payment's
provider time, and go back online. Until then 4i issues online receipts only and logs a warning
for any receipt created more than 5 minutes after its payment.

### Status by polling

The job polls the receipt; Checkbox webhooks are not used. Polling needs no public endpoint and
no second signature scheme, and a webhook that fails for a day is deleted by Checkbox anyway.

### Test register guard

On start, the worker reads the register (`GET /cash-registers/info`). In production
(`NODE_ENV=production`), `is_test: true` stops the fiscalization queue from processing and logs an
error, so test receipts never reach customers. In other environments a test register is required
instead, so development never reaches the tax service. Staging runs with `NODE_ENV=production` too,
but with `SHOP_ENV=staging` it requires a test register (#625).

## Consequences

- Receipts follow payments by seconds normally, and by hours during a Checkbox outage, without
  touching orders.
- One register and concurrency 1 cap throughput at about 2 receipts a second, far above the
  shop's expected volume. A second register would need routing; revisit if volume grows.
- Excess payments wait for the accountant; until then their receipts are a manual follow-up.
- If the 5-minute rule applies, delayed receipts need the offline path, which adds offline codes
  and the 36-hour offline limit to operations.
- Staff must not use the same register from Checkbox's apps while the API drives it.

## Alternatives considered

- **monobank's built-in fiscalization:** monobank can issue receipts itself, but only for its own
  payments; LiqPay would need another path, and refunds would split across two systems.
- **Receipt on `order.paid`:** the same moment for normal card orders, but a receipt records a
  payment (its amount and provider), and only the payment event carries it; a later COD or
  excess receipt would also start from a payment, not from an order status.
- **A fixed morning job that opens the shift:** predictable, but leaves no shift after a failed
  open or a restart; opening on demand covers both.
- **Checkbox webhooks:** less polling, but a public endpoint, a second signature to verify, and
  silent deletion after a day of errors.
- **Building the offline path now:** ready for the 5-minute rule, but complex and possibly
  unnecessary; asking first is cheaper.

## Amendments

### #259 (PR 4i-1, approved 2026-12-16)

- **Settings.** `CHECKBOX_LICENSE_KEY` and `CHECKBOX_CASHIER_PIN` (together or neither; without
  them no receipts are issued), `CHECKBOX_TAX_CODES` (codes for every line and the discount;
  empty when the goods are not taxable) and `CHECKBOX_API_URL`. Production refuses to boot
  without the credentials, without an explicit `CHECKBOX_TAX_CODES` (even empty) or with another
  host. The payment label is "Інтернет еквайринг" for both providers until the accountant says
  otherwise; `rounding_mode` is not sent.
- **More attempts** come from a new optional `attempts` on `JobHandler`, which the outbox relay
  puts on the consumer's jobs (12 for the sale receipt; backoff stays exponential).
- **The register guard runs in the job,** before the first receipt of each worker process,
  rather than at worker start: a wrong register (real outside production, test in it) fails the
  job with an error log before anything reaches Checkbox, and the job is retried, so receipts
  wait instead of being lost once the configuration is fixed.
- **`failed` is final for the job.** Checkbox's `ERROR` or `CANCELLED`, a refusal (a 4xx such as
  `cash_register.receipts_limit`) or a receipt whose total differs from the payment mark the row
  `failed` with the reason and log an error; later runs leave it for staff. Only an outage, a
  `5xx`/`429` or a receipt still `CREATED` after about 30 seconds of polling is retried; the
  retry reads the receipt back (`receipt.already_exists`) instead of creating another.
  *Amended by #472 (T2), 2026-12-25:* only a refusal of the receipt itself is final, not every 4xx.
- **Shifts.** A refused open (another worker opened one, e.g. while Redis is down and the lock
  is skipped) re-reads the current shift and waits for it.
- Online receipts only, as decided above; the late-receipt warning, return receipts and the
  nightly close follow in 4i-2.

### #261 (PR 4i-2, approved 2026-12-16)

- **Return receipts** (`fiscalization.issue_return_receipt`, a consumer of `refund.succeeded`,
  12 attempts): every line of the sale marked `is_return`, the same discount, the refunded amount
  (refunds are always full, so the total must equal the refund), `related_receipt_id` = the sale
  receipt. A sale receipt not issued yet makes the job retry; a payment that never gets one
  (excess, COD) gets no return receipt; a failed sale receipt fails the return
  (`sale_receipt_failed`) without calling Checkbox. Manual refunds get a return receipt too.
- **Nightly close** (`fiscalization.close_shift`, 23:45 Kyiv): waits up to 5 minutes while
  receipts started in the last hour are still pending (the vendor doc lists no call for a
  shift's unfinished transactions, so our own rows stand in), then closes the shift with no body
  and waits for `CLOSED`; no open shift is a no-op. A refusal (e.g. `cash_register.is_not_ready`)
  is retried: 6 attempts, which with the default backoff and the waits is about 35 minutes, not
  the hour the plan estimated. Scheduled jobs now honour `JobHandler.attempts` too. *Amended by #472
  (T12), 2026-12-25:* the job no longer waits inside a run, because receipts share its queue, one job
  at a time, and were held up by the very wait meant for them. While one is pending the run fails and
  comes back (after 10, 20, 40, 80 and 160 s); from the sixth try, about 5 minutes on, it closes the
  shift all the same. 8 attempts, about 21 minutes.
- **Staff order view:** `receipts` (kind, status, amount, payment or refund, fiscal code, tax
  link, issued at, failure reason), read through `FiscalReceiptsReader` in the API process;
  read-only, a re-issue action waits for the admin UI.
- **The 5-minute rule:** a receipt created more than 5 minutes after the payment's (or refund's)
  provider time is logged as a warning; it is still issued online.


### Shift lock renewal (2026-12-18)

- `lock:checkbox-shift` had a fixed 60 s TTL, but opening or closing a shift can hold it for
  minutes (about 30 s of polling, and up to 30 s per Checkbox call), so it could expire under a
  live holder and let a second worker in. The holder now renews it every 10 s while it works
  (TTL 30 s); a crashed holder's lock expires within 30 s.
- Renewal and release are Lua scripts that act only while the lock still holds the owner's
  token, so a holder never extends or deletes a lock another worker took (release used to be a
  `GET` then a `DEL`).

### Accountant's answers (#301, 2026-12-19)

The open questions (decision 7, "Unclear" in `docs/vendor/checkbox/api.md`) were answered by the
accountant on 2026-12-19:

1. **COD orders need our own receipt**; Nova Poshta's payment control does not cover it. They get
   it through Checkbox's Nova Poshta waybill flow (`/api/v1/ettn`): a draft receipt registered
   under the waybill number, which Checkbox fiscalizes when the customer collects the parcel. That
   is the next PR; the research is in the vendor doc.
2. **Excess payments** (paid twice, or after the order was cancelled) get a sale receipt and then a
   return receipt. `ExcessSaleReceiptJob` (`fiscalization.issue_excess_sale_receipt`) consumes
   `payment.excess` and issues the sale receipt the same way as for a normal payment (the order's
   lines, for the amount paid); the refund's return receipt waits for it.
3. **Offline mode is not needed:** the 5-minute rule does not apply to the shop. The late-receipt
   warning is removed, and the offline path ("Open item" above) is not built.
4. **Payment label:** "Інтернет еквайринг", as already sent.
5. **Legal form:** a ФОП. A ФОП that does not pay VAT sends no tax codes (`CHECKBOX_TAX_CODES`
   empty); if it registers for VAT, the codes are a setting change.
6. **When the receipt is due:** no later than the moment the customer receives the order. Card
   receipts, issued at payment, are earlier; a COD receipt is issued at collection.

### Refunds by bank transfer (#433 R9, 2026-12-25)

Answers passed on by the owner:

- **A return receipt says how the money goes back.** Its payment is always cashless (`CASHLESS`). When
  staff send a transfer from the shop's account, the label is "З поточного рахунку", not "Інтернет
  еквайринг", which is only true for a card. The label is ours, from the list in Checkbox's API document
  (version 2.115.0, read 2026-12-25); not tried on a register yet.
- **A return act** (акт повернення коштів) goes with a return above 100 UAH. The shop only reminds staff:
  it holds the buyer's passport details, which the shop does not store.
- **No receipt when the parcel was refused** before it was paid: no refund exists, so none is issued.
- **Our own money coming back** after a double refund is no sale: no receipt, no income. Runbook.

### Line names (#433 R7, 2026-12-25)

A receipt line names the variant after the product: "Льон, синій". Two colours of one fabric were two
equal lines but for the SKU. Receipts already issued keep their names. Checkbox's published API
description gives `good.name` no maximum length, for sales and for waybill receipts alike; this is
known from the documentation only, not from a test receipt.

### COD receipts (#303, 2026-12-19)

The accountant's answer 1, built on Checkbox's Nova Poshta waybill flow (vendor doc, "Nova Poshta
waybill receipts"). The shop never issues a COD sale receipt itself: Checkbox fiscalizes the draft
when the customer collects the parcel, opening a shift if needed.

- **Draft:** shipping writes `shipment.waybill_created` with the waybill row (in one transaction);
  `fiscalization.register_cod_draft` registers a draft for a COD waybill (`POST /api/v1/ettn`: the
  sale receipt's lines and discount, one `ETTN` payment "Експрес-накладна" = the waybill's COD
  amount, `provider: novapost`). Our `fiscal_receipts` row (kind `sale`, the COD payment) stays
  `pending` with `waybill_number` and `draft_ref`.
- **No duplicates:** the create call takes no ID of ours, so every registration first lists the
  drafts from a day before the waybill and matches the waybill number; it creates one only if none.
  The fiscalization queue runs one job at a time, so two registrations never race.
- **Collected:** tracking marks the COD payment succeeded (`payment.succeeded`);
  `fiscalization.record_cod_receipt` reads the draft. `done` (or `returned`): the receipt
  Checkbox made is read for its fiscal code and stored with `provider_receipt_id`. Still `created`:
  the job retries, 14 attempts, about 23 hours; then the job-failure alert and the runbook.
  `receipt_error` / `cancelled`: the receipt fails and staff are alerted (`cod_receipt_error`,
  `cod_cancelled`).
  *Amended by #423 (M12), 2026-12-24:* `fiscalization.record_late_cod_receipts` goes on looking
  every 6 hours, for 90 days, so a receipt issued late, or by hand from the draft, is recorded.
  It then issues the return receipt of a refund that waited for it.
- **Not collected:** staff cancelling the shipment (`shipment.cancelled`, new; since #423 M11 also
  written when tracking finds the waybill deleted in Nova Poshta's cabinet) or the parcel
  coming back (`shipment.returned`) delete the draft at Checkbox and our pending row. A new waybill
  for the order moves the row to it, deleting the old draft first. Since #423 (M5) this also
  revives a receipt whose draft was refused, as long as the parcel is not collected: staff have
  fixed the cause. For the same waybill it stays failed.
  *Amended by #569, 2026-12-25:* a refused receipt goes with its waybill too, unless the parcel was
  collected: nothing was sold, and staff could not clear it from their list. Until the parcel is
  collected the list leaves it out, and the alert says not to issue it by hand yet: a new waybill
  gets a new draft, so the customer would have two receipts.
- **Returns:** a COD refund's return receipt links to `provider_receipt_id` (Checkbox's ID), not
  to our row's ID; Checkbox then marks the draft `returned`.
- **Nightly close:** does not wait for COD drafts (they wait for parcels, not for the shift).
- **Switch:** `CHECKBOX_COD_RECEIPTS`, which production must set: the flow works only on a real
  register with the option on and a Nova Poshta key added in the Checkbox cabinet, and Checkbox has
  no test data for it. Off (the default outside production), COD orders get no receipt, as before.
- **Unverified until launch:** the flow is tested against a fake built from the docs; how often
  Checkbox checks parcels, its webhook, and the exact status spelling are checked on the first real
  COD parcel (#184).

### Refusals and missing receipts (#472, 2026-12-25)

Decided by the owner (Q2). Before this, any 4xx lost the receipt for good, and after 5 h 41 min
nothing picked a receipt up.

- **Only a refusal of the receipt itself is final (T2):** a 422, or `receipt.goods_to_return`,
  `receipt.goods_already_returned`, `receipt.related_not_found`, `receipt.payment_sum_too_small`.
  Checkbox's `ERROR` and `CANCELLED` and our own total check stay final too. Everything else keeps
  the receipt `pending`: a register that is not ready or needs offline mode, a refused PIN or
  license, a test register's monthly limit, a shift that cannot be opened, an unreadable answer.
- **A code the docs do not name keeps the receipt too.** Every repeat carries the same receipt ID,
  which Checkbox answers with `receipt.already_exists`, so trying again can never make a second
  receipt, while failing at once could lose one. The price: staff hear of it the next morning.
- **Read back before failing (T4):** a refused receipt is first looked up by its ID. If Checkbox has
  it, it is recorded; if Checkbox does not answer, it stays `pending`. Only a `pending` receipt can
  become `failed`; one that another worker has issued is left alone, without an alert.
- **COD drafts** have no ID of ours. A refusal about the register or access is retried (12 attempts,
  as for receipts); any other one stays final, because the parcel is still on its way, staff hear of
  it at once, and a new waybill gets a new draft (#423 M5).
- **Hourly (T3),** `fiscalization.issue_missing_receipts` tries every receipt over an hour old, for
  3 days: started ones, card payments (excess ones too) that never got a row, then returns, which
  follow their sale receipt. It asks for the register and the shift once, and stops when Checkbox
  does not answer. COD sale receipts stay with `fiscalization.record_late_cod_receipts`.
- **Every morning at 8:35,** `fiscalization.report_missing_receipts` tries them once more and sends
  one alert (`fiscal_receipt.overdue`) with the order numbers of all receipts over 6 hours old.
  Those over 3 days old are given up: `failed`, for staff to issue by hand. Only if Checkbox says it
  does not have the receipt, though, and only while the register works: with a broken register staff
  could not issue it either, and the shop would then issue a second one. The alert repeats daily
  while receipts are missing.
  *Amended by #569, 2026-12-25:* the same goes for a receipt refused with a code about the register,
  the cashier or access (`cash_register.`, `cashier.`, `online.`, `base.`), even when signing in and
  the shift work. The pass still tries the others.
- **No job-failure alert** for the three card receipt jobs any more: the morning alert replaces it.
- **Known from the documentation only:** the codes above, and that a receipt Checkbox does not have
  is a 404. How Checkbox answers for a shift that has just closed is not documented.

### A silent Redis, and the nightly close (#427, 2026-12-25)

- **A Redis that takes commands but does not answer** counts as down after 200 ms, the rate
  limiter's deadline (*amended by #427 (O6)*). Before, the shift lock and the cached token waited
  without end and no receipt was issued. The work then runs without the lock, as when Redis is down;
  a lock that Redis granted late is freed afterwards.
- **An answer that is empty or cut off is not "no shift"** (*amended by #472 (T17)*): only Checkbox's
  literal `null` or a 404 is. Before, the close took a cut-off answer for "nothing to close" and left
  the shift open without an alert. Now it is retried.
- **Accepted: a return receipt takes today's tax codes** (#472 T18), not those of its sale receipt. The
  shop has no tax codes today. Before `CHECKBOX_TAX_CODES` changes (a VAT registration), the codes must
  be stored with each receipt: that needs a column and a migration.
- **The nightly close checks the register first** (*amended by #427 (O10)*), as receipts do. A
  development worker with live keys fails with `WrongRegisterError` instead of ending the shop's real
  shift.

### Receipts issued by hand (#433 R3, 2026-12-25)

- **The problem.** The runbook sends staff to Checkbox's cabinet when a receipt has failed for good, but
  the shop never heard of the receipt they made. It stayed `failed`, the attention list went on naming
  it, and nobody knew its number.
- **Recording it.** "Чек видано вручну" on the order page (`POST /admin/orders/{id}/receipt/recorded`,
  `orders:write`) takes the receipt and its fiscal code, and writes an audit entry. The shop sends
  nothing: it cannot check the number at Checkbox.
- **Which receipts.** Only `failed` ones, because a receipt fails only when Checkbox surely has not
  issued it (read back after a refusal, and before giving up after 3 days). A `pending` one is still
  being tried, or its outcome is unknown. A sale also needs a payment that succeeded: a
  cash-on-delivery receipt that failed before the parcel is collected gets another try with a new
  waybill, and if the parcel comes back, there is no sale at all.
- **`issued`, with two new columns, instead of a new status.** `recorded_at` and `recorded_by` mark it.
  Every job already leaves an `issued` receipt alone: the sale, excess and return jobs, the hourly and
  the morning pass, the cash-on-delivery jobs, the nightly close, and a failed job a developer runs
  again. A new status would have to be added to each of them, and one forgotten place would issue a
  second receipt. A `CHECK` keeps a recorded receipt `issued`. `issued_at` stays empty: the shop knows
  only when it was recorded. `failure_reason` stays and says why a person had to do it.
- **Its return receipt is made by hand too.** Checkbox links a return by the sale receipt's ID
  (`related_receipt_id`), and staff type a fiscal code, which is not that ID. So the return fails at
  once with `sale_receipt_by_hand`, without a call to Checkbox; staff get the usual alert, and record
  that receipt the same way. The documentation makes the link optional for an ordinary return and
  required for a cash-on-delivery one. An unlinked return is not tried: what the tax service makes of
  it is not documented.
- **Two people, or a repeat.** The order's receipts are locked, the oldest first. The same number again
  changes nothing; another one is refused (`receipt_recorded_differently`), because the customer may
  have two receipts. A number that another receipt has is refused as well (`fiscal_code_taken`): most
  likely the sale's was copied for its return. Two different orders recorded with one number at the
  same moment are not caught.
- **A worker in the middle of sending** the same receipt does not overwrite staff's number. If Checkbox
  issued it after all, an error in the log has its number: the customer then has two.
- **The customer** sees no receipt link in the shop, for these or any others: Checkbox emails its own.
  Staff send the customer the one they made.
- **Not covered:** a cash-on-delivery receipt still `pending` because Checkbox never took notice of a
  collected parcel, or one without any row. It cannot be recorded; the runbook says what to do.
