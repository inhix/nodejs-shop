# 0022. Refunds

- Status: Accepted
- Date: 2026-12-15

## Context

ADR 0011 routes every return of money through `refund_pending` and leaves it only on
`refund_completed`, applied by the payments module once the refund is confirmed. It says the
payments module creates the refund from `order.refund_pending`: a queued job for card payments,
a bank transfer that staff confirm for COD. It supports full refunds only. ADR 0019 adds two
cases that need money back without an order change: a payment with an `excess_reason` (paid
twice, or after the order was cancelled), and a `reversed` update we did not request (a refund
made by hand in a provider's cabinet), which today is only logged.

CLAUDE.md fixes the rules: refunds initiated by staff are queued; payment status changes only
from verified webhooks or reconciliation; every refund produces a return receipt; a customer
payment is never retried automatically (returning money we should not hold is not such a retry,
ADR 0019).

Facts from the vendor docs:

- **monobank** `POST /api/merchant/invoice/cancel` with `invoiceId` and our `extRef`; answers
  `processing`, `success` or `failure`; the result shows in the invoice's `cancelList`, and the
  invoice becomes `reversed` when fully refunded.
- **LiqPay** `action: refund` with `order_id` (our payment ID) and `amount`; answers `status`
  (e.g. `reversed`) and `wait_amount`: `true` means the refund is paid out of future incoming
  payments, so it can take days. LiqPay then sends the status to our callback.
- Neither provider takes an idempotency key for refunds beyond monobank's `extRef`.

Decisions already taken in #236: full-order refunds only (8); entering `refund_pending` queues the
card refund automatically, and COD money goes back by hand with staff recording it (9).

## Decision

### Table

The `payments` module owns `refunds`:

| Column | Notes |
|---|---|
| `id` | UUIDv7; sent to monobank as `extRef` |
| `payment_id` | The payment being returned; unique among refunds that are not `failed` |
| `order_id` | For lookups |
| `reason` | `order` (from `refund_pending`) \| `excess` (an `excess_reason` payment) \| `manual` (a `reversed` we did not request) |
| `amount`, `currency` | Kopiykas, always the full payment amount; the payment's currency |
| `status` | `pending` \| `processing` \| `succeeded` \| `failed` |
| `method` | `provider` (card) \| `bank_transfer` (COD, or a refused card refund; recorded by staff) |
| `provider_modified_at` | For stale updates, as on payments |
| `recorded_by` | Staff user for `bank_transfer` |

The partial unique index stops two live refunds for one payment.

### Card refunds

- **Trigger:** a consumer of `order.refund_pending` (job ID `{eventId}.refund`) creates a `refunds`
  row for the order's succeeded payment. A consumer of `payment.excess` does the same for that
  payment with `reason = excess`; the order is not involved (decision 9 of #149).
- **Job `payments.refund`:** reads the row; if it is not `pending`, it stops (idempotent). It
  calls `PaymentProvider.refund(payment, refundId)` and stores the answer:
  - `success` or `reversed`: `succeeded`;
  - `processing` (or LiqPay with `wait_amount: true`): `processing`, finished by the webhook or
    reconciliation;
  - `failure`: retried with bounded backoff (ADR 0018), then `failed` and staff are alerted.
- **Confirmation** follows the same path as payments (ADR 0019): a verified webhook or the
  reconciliation job sees the payment `reversed` and settles the open refund. A stale or
  duplicate update changes nothing.
- On `succeeded`, the payments module writes `refund.succeeded` in the same transaction. Orders
  applies `refund_completed` from it (only for `reason = order`); fiscalization issues the return
  receipt (ADR 0021).

### COD refunds

A COD payment has no card to return to. When a COD order enters `refund_pending` (goods returned
after delivery), the refund row is created with `method = bank_transfer` and stays `pending`.
Staff send the money by bank transfer outside the shop, then record it through a payments
endpoint (`orders:write` permission, audit-logged). Recording sets `succeeded` and writes
`refund.succeeded`; orders applies `refund_completed` from it as for cards. ADR 0011 already
describes this path ("a bank transfer that staff confirm"), so its actors do not change:
`refund_completed` still comes from the payments module.

### Refunds we did not request

A `reversed` update for a payment with no open refund (a refund made by hand in the provider's
cabinet) creates a `refunds` row with `reason = manual`, already `succeeded`, so the return
receipt is still issued and the money is accounted for. Staff are alerted. The order is not
changed: staff decide whether the order should be cancelled.

### Provider interface

`PaymentProvider` gains `refund(payment, refundId)`, as planned in ADR 0019:

| | monobank | LiqPay |
|---|---|---|
| Call | `invoice/cancel`, `invoiceId`, `extRef` = refund ID, no `amount` (full) | `action: refund`, `order_id` = payment ID, `amount` = full amount in decimal hryvnias |
| Returns | `processing` \| `success` \| `failure`, `modifiedDate` | `status`, `wait_amount` |

## Consequences

- Money goes back without staff pressing a second button: the decision to cancel or accept a
  return is the decision to refund.
- A LiqPay refund paid from future income can stay `processing` for days; the order stays
  `refund_pending` until it is confirmed, as ADR 0011 requires.
- Excess payments are returned automatically and receipted only after the accountant answers
  (ADR 0021).
- COD refunds depend on staff doing a bank transfer; a `pending` bank-transfer refund older than
  a few days needs a staff reminder (admin, Phase 6). *Amended by #477 (V3), 2026-12-25:* transfers
  still to send, and since #571 money returned in the cabinet before shipping and refunds LiqPay
  has not confirmed in 14 days, are in `GET /admin/attention`, with everything else that waits for a
  person, the longest waiting first. The reminder itself is not built yet.
- Partial refunds remain out of scope; adding them needs item-level return records.

## Alternatives considered

- **A staff "refund" button after `refund_pending`:** one more step that can be forgotten, while
  the order already says the money must go back.
- **Letting staff apply `refund_completed` on the order directly for COD:** the approved plan's
  first idea, which would amend ADR 0011. Recording the transfer in payments keeps the money
  facts where they belong and leaves ADR 0011 unchanged.
- **Calling the provider inside the order transaction:** a refund confirmed before the order
  change commits could be lost on a crash; the outbox and job avoid that.
- **Ignoring refunds made in the provider cabinet:** simpler, but they would have no return
  receipt and no record.

## Amendments

### #255 (PR 4h-1, approved 2026-12-16)

- **The order completes in the refund's transaction.** When a refund for `reason = order` becomes
  `succeeded`, the payments module applies `refund_completed` through `OrdersService.applyEvent`
  in the same transaction, as parcel tracking does (ADR 0020), and writes `refund.succeeded`
  for the return receipt. Orders no longer consumes `refund.succeeded`: an order that lags its
  money would show `refund_pending` after the customer was paid.
- **Two jobs instead of one.** `payments.request_refund` consumes `order.refund_pending` and
  creates the row (and `refund.requested` for a card refund); `payments.refund` consumes
  `refund.requested` and calls the provider. Before calling `refund()` it asks the provider for
  the payment's status: a payment already `reversed` (an earlier attempt whose answer was lost)
  is only settled, so a retry never returns money twice.
- **Failures.** The job retries only while the provider does not answer (ADR 0018); a refusal
  (`failure`, a 4xx) marks the refund `failed` at once, with the provider's reason, and logs an
  error for staff. A failed refund frees the payment for a new one.
- **Catch-up.** `payments.refund_missing` (hourly) creates refunds for orders in `refund_pending`
  that have none (orders that reached it before refunds existed, or a missed event) and re-sends
  card refunds still `pending` an hour after creation.
- **Processing refunds.** Reconciliation (every 5 minutes) asks about each `processing` refund
  every 5 minutes in its first hour, then hourly; after 14 days unconfirmed it logs an error and
  asks daily.
- **Staff cancels of paid orders** (and card orders in `fulfilling`) are allowed: the order goes
  to `refund_pending`, its reservation is released, and the refund follows. 4e's
  `refund_not_available` refusal is removed.
- Excess-payment refunds and COD bank-transfer recording follow in 4h-2.

### #257 (PR 4h-2, approved 2026-12-16)

- **Excess payments** are refunded by `payments.refund_excess`, a consumer of `payment.excess`:
  a `reason = excess` refund for that payment, sent by `payments.refund`. The order is not
  involved.
- **Returns:** staff register a return with `POST /admin/orders/{id}/return` while the order is
  `delivered` (the 14-day return period; a `completed` order is refused with
  `return_period_ended`). The order becomes `refund_pending` and the refund follows. Returned
  goods are restocked by staff after inspection, not automatically.
- **COD bank transfers** are recorded with `POST /admin/orders/{id}/refund/recorded`, with an
  optional bank `reference` stored on the refund. The route lives with the other staff order
  actions in the checkout module (they combine orders, payments and audit in one transaction);
  the refund itself is changed only by `RefundsService`, so the money facts stay in payments.
- **Refused refunds** are retried by the hourly catch-up at most once a day per order.
  *Amended by #424:* once a day per payment. Excess payments are included (before, only orders in
  `refund_pending` were), and so is an excess payment whose event was missed.
- The staff order view lists the order's refunds, failed ones included.


### Refund claims (fix, 2026-12-18)

- **One run at the provider.** Before a pending refund goes to the provider, `payments.refund`
  claims it with a conditional update of `last_checked_at` (only a pending refund with no claim,
  or one older than 2 minutes). A run that gets nothing back stops (`in_flight`): a stalled job's
  re-run or the hourly catch-up can no longer send it a second time and fail it on the second
  answer. No row lock is held across the HTTP calls; a run whose provider does not answer frees
  its claim so the job's retry can send it, and a run that dies frees it when the claim lapses.
- **A refusal is checked first.** When the provider refuses a refund, the payment's status is
  asked again: a payment already `reversed` settles the refund instead of failing it. A refused
  status check never fails a refund; it is asked again later.
- **A reversal after a refusal.** A `reversed` update for a payment whose latest refund `failed`
  settles that refund (and so completes the order) instead of recording a `manual` one, which
  would block any new refund and leave the order in `refund_pending`. A `manual` refund is still
  recorded for a payment we never tried to refund.
- **An order cancelled after a refund outside the shop** (#433 R1). Its payment already has a
  succeeded `manual` refund, so no refund is created; the request completes the order instead
  (`refund_completed`), without a second `refund.succeeded` or return receipt.

### Refused card refunds by bank transfer (#472 T1, approved 2026-12-24)

- **The problem.** A refused card refund is retried once a day. Staff who sent the money by bank
  transfer meanwhile had no way to record it, so a later retry could pay the customer twice.
- **First switch, then pay.** `POST /admin/orders/{id}/refund/bank-transfer` replaces the refused
  refund by a `bank_transfer` refund in `pending`. The unique index allows one live refund per
  payment, so from that moment no retry can start; one that started first makes the switch fail
  with 409 `refund_not_refused`. Staff then send the money and record it as for cash on delivery.
  A single "I have paid" button would leave the retry open between the payment and the click.
- **Asked once more.** Before switching, the provider is asked for the payment's status. If the
  money went back after all, the card refund is settled and there is nothing to send; if the
  provider does not answer, the switch is refused with 503 `provider_unavailable`. *Amended by #484 (X1):*
  see "Unclear answers" below.
- **Excess payments** work the same way, one refund at a time, so staff always know which money
  they are recording. Their order is not changed.
- **A reversal while a transfer waits** (someone refunded in the cabinet) settles the card refund
  and closes the transfer as `failed` with the reason `returned_to_card`. One that arrives after
  the transfer was recorded means the money went back twice, and is logged as an error.
  *Amended by #484 (X3), approved 2026-12-24:* staff are also emailed at once in both cases
  (`refund.returned_to_card`), because a transfer may be on its way.

### Unclear answers (#484 X1, #472 T7, #423; 2026-12-24)

- **An answer we cannot read is no answer.** A cut-off body or a maintenance page is retried, like
  a timeout. Before, LiqPay's counted as a refusal: the refund was marked failed, and staff were
  told to send the money themselves.
- **monobank's `cancelList` is read.** While a refund runs at the bank, the invoice still says
  `success`. A request with our refund ID (`extRef`) that is running or done keeps the refund
  `processing` and is never sent again; one that failed fails the refund, also when the bank
  first accepted it. A status we do not know, or a list we cannot read, counts as running.
- **The switch to a bank transfer** is also refused (503) while any refund of the payment runs or
  is done at the bank, and when the API has no credentials for the provider. A provider that
  answers with a refusal (a closed merchant account) still lets staff go on.

### Lost webhooks of outside refunds (#472 T8, T5; 2026-12-25)

- **The problem.** A refund made in the provider's cabinet was known only from its webhook.
  Reconciliation asks about unpaid attempts only, and the payout check sees a refund only if it was
  made before the next morning. With the webhook lost, the order stayed `paid`, could be sent, and
  had no return receipt.
- **`payments.find_outside_refunds`** (hourly) asks the provider for the status of each succeeded
  card payment started in the last 30 days that has no card refund open or done. A reversal takes the
  webhook's path (`applyUpdate`), so a webhook before, after or at the same moment still makes one
  refund, one `refund.succeeded` and one return receipt. No answer, an unclear one or any other
  status changes nothing, and the payment is asked about again.
- **Bounded.** At most 100 payments and 30 seconds a run, newest first, as their orders may still be
  sent; the next run goes on from there (the place is in the worker's memory, so a restart begins
  with the newest). A run starts a check only within its 30 seconds, and a check can take 10 more.
  That is about 2,400 checks a day: with 80 card payments a day each is asked about daily, with
  fewer more often. A refund made more than 30 days after the payment is still known only from its
  webhook.
- **Why not one statement for 30 days?** LiqPay's archive covers a month and shows `reversed`, but
  monobank documents neither the longest period of a statement nor how it lists a refunded payment.
  Both document the status of one payment.
- **Only a full refund is a refund.** A `reversed` whose own amounts say that a part went back
  (monobank's `finalAmount`, LiqPay's `refund_amount`), or that is for another amount than was paid,
  is stored as `ignored` and logged as an error, from a webhook too. While only a part is back, the
  switch to a bank transfer is refused, as for a running refund. LiqPay does not document the status after a
  partial refund, so the runbook asks staff for full refunds only.
- **The customer's email** (T5). Once staff cancel the order it becomes `refunded`, and "money
  returned" is sent for the refund of the payment that paid it, `manual` ones included. Until then
  the order goes on and the customer is told nothing.

### Late returns (#472 T9, approved 2026-12-24, built 2026-12-25)

- **Staff can take back a `completed` order** (its return period is over, and the shop agrees):
  `POST /admin/orders/{id}/late-return` with a reason. The payment gets the same full `order` refund as a
  return in time: by the provider for a card payment, by a recorded bank transfer for COD. The return
  receipt follows from `refund.succeeded` as always.
- **The order stays `completed`** (ADR 0011), so nothing in its history changes. Who did it and why
  is in the audit log (`order.late_return_recorded`), not on the order page: the history accepts only
  transitions. The customer gets no email, and the sales figures still count the order.
- **Once per payment.** With any refund of that payment, also one made in the cabinet, the action does
  nothing. A refused card refund is asked for again once a day, or replaced by a transfer.

### Small gaps in refunds (#472 T14, T16; 2026-12-25)

- LiqPay's refund answer `ok` with the status `failure` or `error` is a refusal: the refund fails, staff
  are told, and it is tried again a day later. Before, it stayed `processing` for good.
- Whoever creates a refund locks the payment's row first, as a provider's update does. Before, a refund
  made in the cabinet and one requested in the shop at the same moment could deadlock; Postgres
  ended one of them and it was retried.

### Refunds LiqPay pays later, and checks with a limit (#472 T6, T10, T11, #484 X4, X7, #423; 2026-12-25)

- **`wait_amount: true` is not done.** *Amends #255.* LiqPay then answers `reversed` at once but
  pays the customer out of the shop's next payments. The refund stays `processing`, with
  `from_future_income` as its `failure_reason`; the order stays `refund_pending`, and there is no
  email to the customer and no return receipt yet. Staff are emailed once
  (`refund.waiting_for_income`).
- **What confirms it.** Only LiqPay's callback without `wait_amount: true`: its page names the
  callback after the payout. The payment's status is not enough, as it says what the refund's
  answer already said. After 14 days staff are emailed once more and can confirm on the order page
  that the customer has the money (LiqPay's cabinet shows it). A late callback then changes nothing.
  LiqPay does not document when the callback is sent. If it comes together with the answer, the
  refund still completes too early; that loses no money and never refunds twice.
- **A time limit.** Reconciliation of refunds and the hourly catch-up start no provider check after
  30 seconds, but always make one. The refunds that waited longest go first, so the next run goes on
  with the rest.
- **`in_flight` is retried.** The run that holds a refund may have died; its job is tried again until
  the claim lapses, instead of leaving the refund to the hourly catch-up.
- **Recording names the refund.** `refund/recorded` takes a `refundId`: an order can wait for its own
  transfer and an excess payment's. Recording a transfer again with another reference, or by another
  person without one, answers 409 `refund_recorded_differently`: two people may have sent it. The API
  marks what can be recorded with `recordable`.
- **The payout check.** A payment refunded by bank transfer still counts as received, as the provider
  kept that money. One whose card refund is under way may be listed by the provider as paid or as
  refunded. monobank's failed `cancelList` entries are ignored, and a partial refund is reported as
  a different amount; that the statement's list has the fields of `invoice/status` is an assumption.
  LiqPay's `wait_compensation` is paid, as in the webhook path.

### Refunds that got stuck or finished too early (#567; 2026-12-25)

- **A provider that refuses the status check** (a 4xx, say for a revoked token) no longer keeps a
  refund `pending` for good. Until a day after the payment's first refund it is asked again, as
  before; then the refund becomes `failed`, so staff are told and can send a transfer. An outage
  still never fails a refund. This amends "a status check never fails a refund" above.
- **"From later payments" goes for every refund.** One made in LiqPay's cabinet, or found reversed
  after a refusal, also waits as `processing` until LiqPay confirms it. Before, it counted as paid
  out: the order was completed and the return receipt issued while the customer had nothing.
- **Money found back while staff switch to a transfer** is recorded the way a webhook does it, under
  the payment's lock, so a retry that has just started is settled instead of clashing with it.

### A repeated event and a refused refund (#589; 2026-12-27)

`requeue-events` can deliver `order.refund_pending` or `payment.excess` a second time. If the provider
refused that refund within the last day, the event now changes nothing. The catch-up job tries again
after a day, as before.
