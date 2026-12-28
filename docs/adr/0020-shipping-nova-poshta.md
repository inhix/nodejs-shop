# 0020. Shipping with Nova Poshta: directory, waybills and tracking

- Status: Accepted
- Date: 2026-12-15

## Context

Parcels go by Nova Poshta, the carrier most Ukrainian shoppers expect. Customers pick a branch
or a parcel locker at checkout; staff create the waybill (ТТН/ЕН) from the admin panel; the
parcel's progress moves the order through `shipped`, `delivered` and `returned` (ADR 0011).
CLAUDE.md fixes the rules:
- carriers sit behind a `ShippingProvider` interface, so Ukrposhta or Meest can follow;
- checkout reads cities and branches from a local Postgres copy, never the live API;
- a single waybill from the admin panel calls the carrier directly and falls back to the queue
  if it is down; bulk waybills, the directory sync and tracking are queued.

Facts from `docs/vendor/nova-poshta/api.md` (read from the live API, 2026-12-15) that shape the
design:

- One JSON endpoint; **every answer is HTTP 200**, failures are `success: false` with numeric
  `errorCodes`.
- **Rate limiting** answers `errorCodes: ["20000401501"]` with "Try again after 0.5 seconds".
  It hit after a single 500-row page.
- **55,737 warehouses** and 11,250 cities. Warehouses have a category (`Branch`, `Postomat`,
  `Store`, `DropOff`), a type (five `getWarehouseTypes` refs), `WarehouseStatus` and
  `DenyToSelect`. Some lockers serve the residents of one building only.
- Names come in Ukrainian and Russian; there is **no English**.
- **A recipient-paid parcel needs Cyrillic recipient names** (`20000201110`).
- **Payment control (`AfterpaymentOnGoodsCost`) is disabled at Nova Poshta lockers**
  (`20000200032`).
- Recipient names are separate `LastName`, `FirstName`, `MiddleName` fields.
- The waybill property list and the tracking status codes are not readable from the API; they
  come from the portal before 4f and 4g.

Decisions already taken in #236: the customer pays Nova Poshta at pickup and `shipping_amount`
stays 0 (2); recipient = buyer, name split into last, first and optional middle name (3);
branches and lockers only, no courier delivery (4); `pickup_point_id` required for new orders
through a `NOT VALID` check (5).

## Decision

### Module and tables

The `shipping` module owns `delivery_cities`, `pickup_points` and `shipments`. Other modules use
its exported `ShippingService`; orders store `pickup_point_id` (a foreign key, as drawn in
`architecture.md`) and a `delivery_snapshot`, and never read shipping's tables.

### Provider interface

Business code depends on `ShippingProvider`; `NovaPoshtaProvider` implements it with our own
`fetch` client:

| Method | Nova Poshta | Used by |
|---|---|---|
| `listCities(page)` | `Address.getCities` | directory sync |
| `listPoints(page)` | `Address.getWarehouses` | directory sync |
| `createWaybill(shipment)` | `InternetDocument.save` | admin action, waybill job |
| `deleteWaybill(ref)` | `InternetDocument.delete` | admin action (before the parcel is handed over) |
| `track(numbers)` | `TrackingDocument.getStatusDocuments` | tracking job |

Every method returns provider-neutral values: our point kinds, shipment statuses and amounts in
kopiykas. The client treats `success: false` as an error, maps `errorCodes` to typed errors, and
retries only `20000401501` after the delay Nova Poshta gives. The API key travels in the request
body, so request bodies are never logged. Responses carry recipient names and phones; the client
returns only the fields we use.

### Directory

- **Sync:** a scheduled job `shipping.sync_directory` runs nightly at 03:00 Kyiv time. It pages
  through cities, then points, at about one request per second, and upserts by
  `(carrier, provider_ref)`.
- **Removed points are kept.** A point missing from a complete sync gets `is_active = false`;
  rows are never deleted, because orders and shipments refer to them. A sync that fails halfway
  deactivates nothing.
- *Amended by #470 (S3, S11, S12), 2026-12-25:* **points are closed only in the last step, all
  together or not at all.**
  - A point that is gone and one that comes back as not offered count the same. If they are more than
    20% of the points active before the first page, none is closed, the job fails without a retry, and
    staff get the "job failed" alert. A renamed status at Nova Poshta therefore closes nothing.
    Points that are new or open again are offered at once.
  - A page without a total, or an empty page before the total is reached, fails the sync (retried).
  - A page Postgres refuses is stored row by row, without the odd row, which is logged and counted as
    skipped. The same `Ref` twice is no problem then: the later row wins.
  - *Amended by #581, 2026-12-26:* a point the carrier still lists stays open when its row could not
    be stored or read, as long as its `Ref` could and it is not marked closed. It still counts in
    the 20%, so an answer in which most rows are unreadable still fails the job and alerts staff.
- **Which points customers can pick:**

  | Nova Poshta type | Our `kind` |
  |---|---|
  | "Поштове(ий)", "Вантажне(ий)", "Поштове відділення з обмеження" (Parcel Shop) | `branch` |
  | "Поштомат" (Nova Poshta locker) | `locker` |

  Not offered (`is_active = false`): PrivatBank lockers ("Поштомат ПриватБанку"), lockers for one
  building's residents (`PostMachineType = ForResidentsOfEntrance`), points whose
  `WarehouseStatus` is not `Working`, and points with `DenyToSelect = 1`.
- **Search** for the storefront picker reads Postgres only: cities by name prefix, points by
  city, with indexes for both.
- **Names are Ukrainian in both locales.** Nova Poshta has no English names, and customers match
  the branch name against Nova Poshta's SMS and app, which use Ukrainian.

### Checkout rules (PR 4d)

- A pickup point is required and must be active.
- **COD orders go to branches only**, also when a card order switches to COD (#425 N7).
  Lockers are hidden for COD, because Nova Poshta disables payment control there.
- **Recipient names in Cyrillic.** Last and first name (middle name optional) accept Ukrainian
  letters, apostrophe, hyphen and space only, because the customer pays the carrier and Nova
  Poshta refuses non-Cyrillic data for a recipient-paid parcel.
- The order keeps a `delivery_snapshot` (city, point number, address, kind) as it was at
  purchase, like the price snapshot on order items.
- *Amended by #470 (S5), 2026-12-25:* **staff can correct the pickup point, phone and name until a
  waybill exists**, with `PATCH /admin/orders/{id}/delivery`: a parcel that does not fit the locker, a
  branch that closed, a mistyped phone.
  - Allowed in `pending_payment`, `confirmed`, `paid` and `fulfilling` without a live shipment.
    Otherwise 409 `delivery_not_changeable` or `shipment_exists` (staff delete the waybill first). It
    locks the order's row, as asking for a waybill does, so a waybill never gets the old data.
  - The rules are those of checkout. A new point replaces the snapshot; the current one may stay
    although it has closed. An order placed without a pickup point can get one.
  - The audit entry names the points and masks the names and the phone. The customer gets no email:
    staff agree the change with them first.

### Waybills (PR 4f)

- A `shipments` row is created when staff start shipping an order (one per order in Phase 4).
  Our sender details (sender counterparty, contact, phone, sending branch) are configuration.
- **Single waybill from the admin panel:** calls `createWaybill` directly, because staff wait
  for the waybill number. If Nova Poshta is unavailable (network error, 5xx, rate limit after
  retries), the shipment is put on the `shipping` queue and the admin sees "queued". Validation
  errors (bad data) are shown to staff and not queued.
- **One waybill per shipment, even on timeouts** (#249 review). The request and the job claim
  the row (`creating` until `claimed_until`) before calling Nova Poshta. Every provider call
  settles within `CARRIER_CALL_LIMIT_MS` (60 s, rate-limit retries and waits included), and the
  claim lasts two such calls plus a minute (180 s). Every write after a call is conditional on
  still holding the claim (`status = 'creating'` and the `claimed_until` this caller set); a
  caller whose claim ran out writes nothing and leaves the row to the attempt that took it over.
  If that late caller did create a waybill, it is not dropped: it is logged with its number and a
  `shipment.needs_check` event alerts staff to it.
- **An attempt that dies after asking for a waybill is not repeated** (amended 2026-12-24, #427
  O1). `waybill_call_at` is saved just before `InternetDocument.save` and cleared only when Nova
  Poshta surely created nothing. An expired claim is taken over only without it; with it (the
  process died, or the result could not be saved) the shipment becomes `needs_check` with a staff
  alert, like a timed-out create. If the job has no attempts left, deleting the shipment in the
  admin panel does the same first (409 `waybill_unconfirmed`, #470 S13), and a second delete then
  clears it. An expired claim without
  the mark can be deleted at once.
- **A timed-out create is not retried.** `InternetDocument.save` is not idempotent, and the
  vendor pages we have document neither a client reference to send with it nor a way to list or
  search waybills by one (docs/vendor/nova-poshta/api.md, "Unclear"). So when the save call may
  have reached Nova Poshta without us reading the answer (a timeout or dropped connection, an
  unreadable answer, HTTP 500/502/504), the shipment becomes `needs_check` and a
  `shipment.needs_check` event (`outcome_unknown`) sends a staff alert. Neither the request nor the
  job calls Nova Poshta for it again. Staff look for the order's waybill in the Nova Poshta cabinet,
  delete any they find there, delete the shipment in the admin panel, and request a new one. A
  failure that surely created nothing (connection refused, DNS failure, HTTP 429/503, rate limit
  after retries, a refusal) is queued or failed as before. A failed `Counterparty.save` is always
  retried: a repeated recipient registration does not ship anything.
- **Deleting a waybill** is allowed only while the parcel is still with the shop: `queued`,
  `needs_check` or `created` (Nova Poshta is asked first), and `lost` while the order is still
  `fulfilling`. After that it is refused with `waybill_not_deletable`, because it would stop the
  tracking and drop a COD order's receipt draft (amended 2026-12-24, #413).
  *Amended by #470 (S8), 2026-12-25:* a lost parcel's order is now always `shipped`, so staff close
  the parcel. Deleting a `lost` one still works for an order left `fulfilling` before this change.
  *Amended by #477 (V1), 2026-12-25:* the request names the shipment staff saw (`shipmentId`). When
  another one is live by now it answers 409 `shipment_changed`, so an old page never deletes a
  colleague's new waybill.
- *Amended by #470 (S2), 2026-12-25:* **an order is never cancelled while its waybill is being
  made.** Inserting a shipment and cancelling an order both lock the order's row first, then check:
  the order is still `fulfilling`, or it has no live shipment. Whichever comes second gets 409
  (`order_not_ready_for_shipment` or `shipment_exists`). No lock is held during a call to Nova
  Poshta. The order's status is read again just before `InternetDocument.save`; if it is not
  `fulfilling`, the shipment becomes `cancelled` and nothing is asked for. Lock order: tracking
  locks a shipment, then its order, then stock. So whoever holds an order's lock may read its
  existing shipments but must not lock or wait for them. If tracking still finds an order that does
  not follow its parcel (one cancelled, say), it logs an error with the order's status.
- *Amended by #470 (S1), 2026-12-25:* **a waiting waybill is tried for 24 hours.** The first job
  stops after about 21 minutes (ADR 0018). `shipping.retry_waybills` then runs every 15 minutes for
  shipments asked for at least 15 minutes ago that are `queued` or whose claim ran out.
  - It uses the same claim as every other attempt, so it never makes a second waybill: one with
    `waybill_call_at` set, or whose create call gets no clear answer, becomes `needs_check`.
  - The longest untried go first, and a run stops after 3 tries in a row without an answer, because
    parcel tracking waits in the same queue.
  - After 24 hours a shipment nobody works on, and for which Nova Poshta was not asked, becomes
    `failed`. Staff can then request a new one.
  - `shipment.failed` alerts staff with the order number: `gave_up` after the 24 hours, `refused`
    when Nova Poshta refused a waybill for a job (a bulk request, say). A refusal shown to the staff
    member who asked sends no alert.
  - *Amended by #477 (V24), 2026-12-25:* the general job-failure alert (#295) is no longer sent for
    `shipping.create_waybill`: it named no order, and the shop was still trying. The failure stays
    in the log. Until the 24 hours are over, staff see such a waybill under "needs attention" from
    30 minutes on (`WAYBILL_DELAYED_MINUTES`), and no longer among those ready to send.
- **Bulk waybills** are queued, one job per shipment: the consumer of its `shipment.requested` event,
  so the job ID is `{eventId}.shipping.create_waybill` (ADR 0018).
- **Waybill fields:** service type `WarehouseWarehouse`, for a locker too, as Nova Poshta's locker page
  says (`WarehousePostomat` is only in its reference list), payer
  `Recipient`, payment `Cash` (decision 2), declared value = order total.
  *Amended by #470 (S6), 2026-12-25:* a locker parcel's longest side is sent as its length and the
  shortest as its height, because Nova Poshta limits each side by name (60 × 40 × 30 cm).
- **COD** uses payment control (`AfterpaymentOnGoodsCost` = order total), so the customer pays
  the goods at pickup and the money comes to our account. The exact property names are
  confirmed from the portal's waybill page before 4f.
- Creating a waybill does not move the order (ADR 0011): the parcel is not with the carrier yet.

### Printing (#440, 2026-12-25)

- **The API fetches the file and passes it on.** Nova Poshta's printable files are at addresses that
  contain the API key, so the address never reaches a browser, a log or an error.
- **Only a real PDF counts.** The docs do not say what comes back for a wrong key or an unknown
  waybill; anything else is 503 `carrier_unavailable`, and redirects are not followed.
- **All or nothing, for parcels still with the shop** (shipment `created`). A PDF without one of the
  chosen parcels would be noticed only at the branch.
- **Three formats**, the browser remembers the last: labels six to an A4 sheet (the default: the shop
  has an ordinary printer), labels of 100 × 100 mm, and the waybill itself, which the docs ask for on
  a single-place parcel handed over without a register.
- What was printed is not recorded: printing twice does no harm. Registers are left for later.
- With any `NOVA_POSHTA_API_URL` but the official one, files come from that same address, so a
  development shop never asks the real Nova Poshta.
- Before launch: print one real label and two real waybills in one file with the shop's own key.

### Tracking (PR 4g)

- A scheduled job `shipping.track_parcels` runs every 2 hours (a constant in the code). It asks Nova Poshta for
  shipments with a waybill that are not final, in batches of the documented maximum, sending our
  sender phone so the full status comes back.
- Each answer maps the Nova Poshta status code to our shipment status (`created`, `in_transit`,
  `delivered`, `returning`, `returned`). The mapping is written from the portal's status table
  before 4g, never guessed.
- A status change writes an outbox event: `shipment.accepted`, `shipment.delivered`,
  `shipment.returned`. Orders applies `parcel_accepted`, `parcel_delivered` or `parcel_returned`
  from them; payments marks a COD payment succeeded on delivery (`architecture.md`). Staff can
  apply `parcel_accepted` and `parcel_returned` by hand when tracking lags.
  *Amended by #433 (R2), 2026-12-25:* there is no staff action for `parcel_accepted`, and the one
  for `parcel_returned` is only for a parcel tracking cannot finish (next point).
- *Amended by #433 (R2) and #470 (S4, S7), 2026-12-25:* **a parcel tracking cannot finish goes to
  staff.**
  - *Lost:* code 124, on the way to the customer or back. `shipment.lost` alerts staff.
    *Amended by #470 (S8), 2026-12-25:* also when it is the first thing tracking learns about the
    parcel. It then counts as handed over (ADR 0011), and the customer gets no "on its way" email.
  - *No longer tracked* (`tracking_stopped_at`): unfinished 60 days after its waybill was asked for,
    or its waybill, the return one included, is gone at Nova Poshta after the parcel was handed over:
    deleted (code 2), or not found (code 3) in two runs in a row. The shipment keeps its status.
    `shipment.tracking_stopped` alerts staff, once.
  - Staff ask Nova Poshta, then close the parcel with `POST /admin/orders/{id}/shipment/close` and a
    reason (audit-logged). It applies `parcel_returned` (ADR 0011). A lost shipment stays `lost`,
    any other becomes `returned`, and `shipment.returned` drops a COD order's receipt draft. The
    customer of a card order is told that the parcel was not delivered, not that it came back. A
    parcel that is still tracked is refused with `parcel_not_closable`.
  - *Redirected parcels:* our copy of the vendor page does not say whether a redirect (code 104)
    makes a new waybill. If a parcel on its way shows one, its number is logged and not followed. A
    real redirect is to be tried before launch (#184).
- *Amended by #470 (S9), 2026-12-25:* a parcel or a call to Nova Poshta that fails does not stop the
  others: the run goes on, and only at its end does the job fail, so it is retried and staff are
  alerted. A parcel that failed goes to the back of the line.
- The return-period job in orders applies `return_period_ended` 14 days after delivery
  (decision 15).

## Consequences

- Checkout never waits for Nova Poshta, and a Nova Poshta outage stops neither checkout nor the
  admin panel (waybills queue).
- The directory can be up to a day old. A branch closed today can still be picked tonight; the
  waybill call then fails with a validation error, and staff agree another point with the customer
  and change the order's (#470 S5).
- A signed-in customer's next checkout starts with the pickup point of their last order (#753), read
  from that order; nothing more is stored. A point closed since then is not offered.
- Hiding lockers for COD costs some COD customers convenience; it avoids parcels that Nova
  Poshta would refuse.
- Requiring Cyrillic names refuses customers who type in Latin. The form says why.
- Polling every 2 hours means order statuses lag the parcel by up to 2 hours. Acceptable for
  emails; revisit if Nova Poshta's status webhooks become available to us.
- Adding Ukrposhta or Meest means another `ShippingProvider` and a `carrier` value; checkout and
  orders do not change.

## Alternatives considered

- **Live search against Nova Poshta at checkout:** always current, but CLAUDE.md forbids it, and
  checkout would fail with the carrier.
- **Deleting points that disappear from the directory:** keeps the table small, but breaks the
  references from past orders and shipments.
- **Offering PrivatBank lockers:** more choice, but their size limits and COD rules are not in
  the docs we have.
- **Lockers for COD through cash return (`BackwardDeliveryData` with `Money`):** possible, but
  the recipient pays an extra transfer fee and the money comes back later than with payment
  control.
- **Transliterating Latin names to Cyrillic:** fewer refused forms, but names come out wrong
  and the waybill must match the recipient's ID document.
- **Transliterated English point names:** nicer for `en`, but they would not match what Nova
  Poshta shows the customer.
