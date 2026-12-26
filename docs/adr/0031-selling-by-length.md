# 0031. Selling by length: quantities in thousandths of a unit

- Status: Superseded by [0032](0032-fabric-length-measure.md)
- Date: 2026-12-22

## Context

The shop sells fabric (#344): customers buy a length, such as 1.3 m, at a price per metre. Every
layer counts whole units today: the contracts (`z.int()`, at most 99 per cart line), the
database (`integer` quantities with `CHECK (quantity > 0)` and
`CHECK (line_total_amount = unit_price_amount * quantity)`), stock reservation (it refuses 1.5),
the Checkbox receipt (quantity × 1000), the order email ("× 2"), and the storefront's cart
controls (−1 / +1) and its `__Host-cart-count` cookie.

Money is an integer number of kopiykas and is computed only by the API (CLAUDE.md). A length
times a price per metre can produce a fraction of a kopiyka, and a fiscal receipt must add up
to the amount paid exactly (`ReceiptTotalMismatch`). Checkbox's official API specification
(`https://api.checkbox.ua/api/openapi.json`, v2.114) gives `quantity` as an integer in
thousandths ("1 шт = 1000, 2.25 кг = 2250") and `price` in kopiykas "за quantity = 1000", and it
returns a computed `sum` per line, but it does not say how that sum is rounded
(`docs/vendor/checkbox/api.md`, "Fractional quantities").

The decisions were taken by the owner on 2026-12-22 (tracking issue #365).

## Decision

**Quantities.** Every quantity is an integer count of thousandths of its unit: one piece is
`1000`, 1.3 m is `1300`. This holds in the contracts, the database (cart items, stock levels,
reservations, order items), the services and Checkbox's `quantity`, which takes the same
encoding unchanged. One integer type serves pieces and metres; no column changes type.

**Sale unit.** Each variant has a sale unit, `piece` or `metre`, a minimum quantity and a step,
all in thousandths. Pieces: minimum 1000, step 1000. Metres: defaults 500 (0.5 m) and 100
(0.1 m), set per variant by staff through the admin API. A cart line's quantity must be at
least the minimum and the minimum plus a whole number of steps; the API refuses anything else.

**Exact line totals, no rounding.** A metre variant's price must be a multiple of 10 kopiykas,
and its minimum and step multiples of 100 (0.1 m). Then
`line total = price × quantity / 1000` is always a whole number of kopiykas, so neither the API
nor Checkbox ever rounds a line. The API refuses a metre variant's price, minimum or step that
breaks this. Pieces keep any price. One helper in `packages/contracts` computes a line total for
the API and for any preview on a page; the API's result is the one that counts. When Checkbox
returns a receipt, the fiscal code compares each line's `sum` with ours and stops, as it does
for totals, on any difference.

**Limits.** At most 100 m (100 000) on a metre line and 99 pieces (99 000) on a piece line.

**Counts.** "How many items" (the cart badge, "N товарів" on an order) counts lines, not the sum
of quantities: 1.3 m and two pieces add up to nothing meaningful.

**Stock.** Stock levels and reservations are in the same thousandths. A metre variant is in
stock only while at least one minimum cut is available; a shorter remnant is not sold online
(staff can list it as a product of its own).

**Migration.** Existing quantities are multiplied by 1000 and every existing variant becomes a
`piece` with minimum and step 1000, in one migration, so every order, cart and reservation keeps
its meaning.

**Order of work.** L1 (this ADR), L2 (API: contracts, migration, services, fiscal receipts,
emails, and `docs/architecture.md`), L3 (storefront: a length picker, metre steps in the cart,
quantities shown as "1,3 м" or "2 шт"). Admin screens for the unit come with Phase 6 (#323).

## Consequences

- No rounding rule exists anywhere, so the API, previews and Checkbox cannot disagree about a
  line; the existing exact-total checks stay as they are.
- Staff cannot price fabric at, say, 245,37 ₴ per metre; fabric is priced in whole hryvnias or
  tens of kopiykas in practice. A different price rule (or steps finer than 0.1 m) would need a
  rounding rule confirmed with Checkbox first, and a new ADR.
- Every layer that touches a quantity changes once (L2, L3); afterwards a new unit (kilograms,
  for instance) is data, not code.
- Quantities read in the database or logs are thousandths (`1300`, not `1.3`): the column
  comments and `docs/architecture.md` say so.
- A remnant shorter than the minimum cut stays in stock but cannot be ordered online.

## Alternatives considered

- **Centimetres for fabric, whole units for pieces:** the same integer meant different things
  per variant, and Checkbox would still need thousandths.
- **`numeric` quantities:** exact, but every quantity becomes a decimal string in JavaScript,
  and money still needs a rounding rule.
- **Round half up once per line:** the plan's first choice; dropped because Checkbox does not
  document its own rounding, and a one-kopiyka disagreement fails the receipt. A sandbox test
  could settle it, but the price rule removes the question for free.
- **Ask Checkbox support first:** would hold the work for an answer the price rule does not
  need.
