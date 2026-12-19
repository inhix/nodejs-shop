# 0026. Discount codes

- Status: Accepted
- Date: 2026-12-16

## Context

#236 decision 12 sets the scope: a fixed amount or a percent off the subtotal; a minimum order, a
validity window, a total usage limit and one use per customer; one code per order, no stacking,
no product-specific codes. Orders already carry `discount_amount` and the totals `CHECK`
(`total = subtotal − discount + shipping`), and fiscal receipts send the discount to Checkbox as a
receipt-level discount (ADR 0021). Checkout compares the total the customer was shown with the
server's total (`price_changed`), so the customer must be able to see a code's effect before
paying. Guests have no account, yet "once per customer" must mean something for them. The plan
was approved in #271 (all as recommended).

## Decision

### Tables (checkout module)

- `discount_codes`: `code` (upper-cased, unique, `[A-Z0-9-]{4,32}`), `kind` (`percent` |
  `fixed`), `value` (1–100, or kopiykas), `min_order_amount`, `starts_at`/`ends_at` (nullable),
  `max_redemptions` (nullable), `redemption_count`, `active`, `note`, `version`.
- `discount_redemptions`: one row per order that used a code: the code, the order (unique), the
  account (nullable), the phone (E.164) and email as on the order, the amount taken off, and
  `status` (`active` | `released`).

`redemption_count` is kept next to the redemptions under the code row's lock, so the total limit
is checked without counting rows and two checkouts cannot both take the last use.

### Staff (4l-1, #271)

Under `/admin/discount-codes` with a new permission `discounts:write` (staff and admins): list
(search by part of the code, active filter, cursor pages), get, create, `PATCH` (optimistic
`version`, as the catalog), delete. The code's text never changes; its kind and value change only
before the first use (`discount_code_used`); dates, limits, the note and `active` can always
change; a used code cannot be deleted, only deactivated. Every change is audit-logged.

### Customers (4l-2)

- **Preview:** `POST /store/discount-codes/check {code}` returns the discount for the current cart,
  or why the code cannot be used; limited to 20 a minute per IP so codes cannot be guessed.
- **Checkout** takes `discountCode`; the shown total must include the discount. The code is
  checked again inside the checkout transaction, with the code row locked.
- **Once per customer:** a code counts as used if an active redemption matches the account, the
  phone or the email, so a guest cannot reuse it with a new email but the same phone, or the
  other way round.
- **Released:** an order cancelled or expired before payment releases its redemption (and the
  count); once paid (or a COD order delivered) it stays used, refunds included.
- **Amounts:** a percent rounds down to the kopiyka; a fixed amount above the subtotal is capped so
  the order still costs at least 1 UAH (a zero total is refused at checkout, and card payments
  cannot be 0).

## Consequences

- Promotions need no developer: staff create, schedule and retire codes.
- One check, in one place, decides whether a code applies, both for the preview and inside
  checkout; the preview can still differ if the cart or the code changes in between, which
  checkout reports like any total change.
- Phone and email matching can refuse a second household member who shares a phone; acceptable
  for one-per-customer promotions.
- A refund does not give a code back; staff can make a new code if a customer asks.

## Alternatives considered

- **Per account only:** simpler, but guests could use a code again and again with new emails.
- **Counting redemptions on each use:** no counter to keep in step, but the limit check would race
  without a lock on the code anyway.
- **Product- or category-specific codes, stacking:** out of scope by decision 12; the model
  leaves room to add a target later.
- **Codes in the cart (applied to the cart, not the order):** the cart would have to keep a code
  that may expire while it sits; checking at preview and checkout keeps one source of truth.

## Amendments

### #293 (PR 4l-2)

- **The check** takes optional `email` and `phone` besides `code`: with them, "once per
  customer" is checked before checkout too; without them only the account (if signed in) is.
  Checkout checks every rule again with the code row locked.
- **Refusals** are 409 Problem Details, the same from the check and from checkout:
  `discount_code_invalid` (unknown or inactive), `discount_code_not_started`,
  `discount_code_expired`, `discount_code_minimum` (with `minOrder`), `discount_code_exhausted`,
  `discount_code_already_used`, `discount_code_not_applicable` (it would take nothing off, e.g.
  1 % of a few kopiykas, or anything off an order of 1 UAH).
- **Released** by `checkout.release_discount`, a consumer of `order.cancelled`: only unpaid orders
  reach `cancelled` (a paid cancel goes to `refund_pending`, ADR 0011), so the event is exactly
  "cancelled or expired before payment". A COD parcel refused at the branch (`returned`) keeps
  its code used, like a refund.
- **Staff** see the code an order used in the order view (`discountCode`).

