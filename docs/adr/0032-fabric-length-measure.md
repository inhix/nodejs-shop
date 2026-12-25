# 0032. Fabric as a length measure beside pieces

- Status: Accepted
- Date: 2026-12-23
- Supersedes: [0031](0031-selling-by-length.md)

## Context

The shop sells fabric by length (#344, #365) and keeps selling ordinary products by the piece.
ADR 0031 changed every quantity in the system to thousandths of a unit so one encoding would
serve both. The owner rejected that on 2026-12-23: fabric should be added next to what works,
not by rewriting how every product is counted.

Today a quantity is a whole number of pieces everywhere: the contracts (`z.int()`, at most 99 per
cart line), the database (`integer` columns, `CHECK (quantity > 0)` and
`CHECK (line_total_amount = unit_price_amount * quantity)`), stock reservation with row locks,
the Checkbox receipt (`quantity × 1000`, its own thousandths), the order email ("× 2") and the
storefront's cart controls. Money is an integer number of kopiykas and is computed only by the
API. Checkbox's official API specification does not say how it rounds a line whose
`price × quantity / 1000` is not whole (`docs/vendor/checkbox/api.md`, "Fractional quantities").

## Decision

**A measure per variant.** Every variant has a `measure`: `piece` (the default, so every
existing variant) or `length`. A `length` variant counts in whole **steps of 10 cm**: a cart
quantity of 13 is 1.3 m, a stock level of 1000 is a 100 m roll. Quantities stay whole numbers in
the same columns, so the cart, stock levels, reservations (with their row locks), order items
and every existing check keep working unchanged for both measures.

**Minimum and step.** A `length` variant has a minimum quantity (default 5 = 0.5 m) and a step
(default 1 = 10 cm), both in 10 cm steps and set per variant by staff through the admin API. A
fabric line's quantity must be at least the minimum and the minimum plus a whole number of
steps. Pieces keep minimum 1 and step 1. At most 1000 (100 m) on a fabric line; at most 99 on a
piece line, as today. *Amended by #425 (N9), 2026-12-25:* the minimum must be a multiple of the
step; staff cannot save another one. With a minimum of 0.5 m and a step of 30 cm, two cuts of
0.5 m made 1.0 m, which could not be ordered. Now any two lengths that can be cut add up to one that
can. Fabric saved before keeps working as it is, by the rule above, until staff change its minimum
or step.

**Prices.** The stored price stays "price for one quantity", as for every product: a fabric's
price is per 10 cm. Staff and customers think in metres, so the API takes and returns a fabric's
price per metre too and converts it (price per 10 cm = price per metre ÷ 10). A price per metre
must be a multiple of 10 kopiykas, so the price per 10 cm is whole and every line total is
exact: nothing is ever rounded. Order items snapshot the price per 10 cm and the measure.

**Fiscal receipts.** A piece line goes to Checkbox as today. A length line goes as metres:
`quantity` = steps × 100 (Checkbox's thousandths of a metre) and `price` = the price per metre.
The two describe the same amount exactly. When Checkbox returns a receipt, the fiscal code
compares each line's `sum` with our line total. *Amended by #425 (N10), 2026-12-25:* a difference is
logged as an error for a developer and the receipt stays issued: by then it exists at the tax
office, so there is nothing left to stop. (Our own total is checked before sending, and a mismatch
there does stop the receipt.)

**Counts.** "How many items" (the cart badge, "N товарів" on an order) counts pieces as today
and each fabric line once.

**Stock.** A fabric is in stock only while at least one minimum cut is available; a shorter
remnant is not sold online (staff can list it as a product of its own). *Amended by #484 (W1),
2026-12-25:* staff type the metres that are free to sell: the roll without the fabric of open
orders, cut or not. The API adds the reserved metres itself; before, a parcel that was packed when
somebody measured the roll was taken off twice. The same holds for pieces.

**Display.** Fabric quantities read as lengths ("1,3 м"; "1.3 m" in English) and fabric prices
per metre ("245,50 ₴/м"); pieces read as today. One formatter in `@shop/ui` beside
`formatMoney`.

**Order of work.** L1b (this ADR), L2 (the API, additive: the variant columns, validation in the
cart and checkout, stock, receipts, emails, the admin API, and `docs/architecture.md`), L3 (the
storefront: a length picker, steps in the cart, the new display). Admin screens come with
Phase 6 (#323).

## Consequences

- Nothing about pieces changes: no data migration of existing quantities, and the existing tests
  stay as they are. Fabric adds columns, rules and tests.
- Two measures mean every place that shows or limits a quantity asks which measure it is; the
  formatter and the per-measure limits keep that in one place each.
- Fabric is sold in 10 cm steps at the finest. A finer step would need a smaller counting unit
  and a new ADR.
- Staff cannot price fabric at, say, 245,37 ₴ per metre; fabric is priced in whole hryvnias or
  tens of kopiykas in practice.
- A remnant shorter than the minimum cut stays in stock but cannot be ordered online.

## Alternatives considered

- **Thousandths of a unit for every quantity (ADR 0031):** one encoding for all, but it rewrites
  and migrates every quantity in the system to add one kind of product.
- **A separate length column next to `quantity`:** two quantities per line that every query and
  check would have to choose between.
- **Steps of 1 cm:** finer, but a price per centimetre is whole only if the price per metre is a
  whole number of hryvnias, and nobody buys fabric by the centimetre.
- **A separate price-per-metre column:** its own arithmetic beside the existing one; converting
  at the API's edges keeps one calculation.
