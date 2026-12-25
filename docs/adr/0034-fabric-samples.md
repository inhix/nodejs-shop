# 0034. Fabric samples as their own kind of line

- Status: Accepted
- Date: 2026-12-23

## Context

Customers want to see and touch a fabric before buying metres of it (#344, #388). The E1 design
offers "Зразок 10×10 см — 25 ₴" on the product page. A sample is of one colour, so of one variant,
and a customer may want a sample of one colour and a length of the same colour in one order.

Cart lines and order lines are unique per variant, a variant has one measure and one price
(ADR 0032), and stock is counted in 10 cm steps of the roll's full width. A 10×10 cm swatch is
none of these: it is a piece, has its own price, and uses a sliver of the roll.

## Decision

**A line has a kind.** `cart_items.kind` is `product` (the default, so every existing line) or
`sample`, and a line is unique per cart, variant and kind. Order items have
the same column. A sample line is always one piece; the database checks it.

**The price is the product's.** `products.sample_price_amount`, in kopiykas, above zero. Empty
means the product has no samples. Every colour's sample costs the same. The API refuses a sample
price on a product sold by the piece (`not_sold_by_length`).

**The size is fixed** at 10×10 cm for every fabric, so it is text, not data.

**Its own routes.** `POST /store/cart/samples` and `DELETE /store/cart/samples/{variantId}`. The
`/items` routes only ever touch product lines, so existing clients cannot change a sample by
accident. Adding a sample that is already in the cart changes nothing.

**Limits.** One sample per variant, 10 per order. Samples do not use up the 50 product lines. As
with product lines, signing in keeps everything from both carts, so a cart may hold more than 10
samples; checkout refuses it until the customer removes some.

**Stock.** A sample reserves and deducts nothing. It is offered while its variant could be bought:
on sale, with at least a minimum cut in stock. Staff correct the roll by hand if samples add up.

**Payment.** An order of samples alone is paid by card only: a 25 ₴ parcel left uncollected costs
the shop more than it earns. Samples ordered together with products can use cash on delivery. The
rule applies at checkout and when an order is switched to cash on delivery.

**Discount codes** apply to samples as to any other line.

**Returns** (*amended by #432 (Q6), 2026-12-25; the owner's decision*). Samples of proper quality cannot
be returned or exchanged; a sample that is faulty or not the one ordered is replaced or refunded. The
returns page, the public offer and the note under the sample button say so. The product page's
"14 днів на повернення" points to the conditions instead of promising it for everything. Staff's actions
in the admin do not change: a return is still of the whole order, and staff decide. Whether cut fabric
can be returned is open, and no text says anything about it.

## Consequences

- Nothing changes for product lines: existing rows become `product`, and their routes, limits and
  prices are the same.
- The home page's hero names a price (25 ₴) while each fabric has its own: the text in the
  storefront's messages must be changed if the shop's usual sample price does.
- Everything that identifies a line by variant alone must now use the kind too: the order's
  uniqueness, "buy again", and the storefront's line keys and controls.
- On the receipt a sample has its own item code, the fabric's SKU with `/SAMPLE`, since the price
  and unit differ (*amended by #425 (N12), 2026-12-25:* it was `-SAMPLE`, which another product's SKU
  could be; a SKU cannot contain `/`), and is named "Зразок: <fabric>, <colour>"; emails name it the same way.
- Stock on hand drifts by the samples cut from a roll until staff correct it.

## Alternatives considered

- **A catalog variant per sample:** no new kind of line, but every colour would have a second
  variant that filters, colour choices, "price from", counts and stock would all have to exclude,
  and a product's variants must share one measure.
- **A separate product for samples:** staff would keep a second catalog in step with the first.
- **One sample price for the whole shop:** simpler, but some fabrics should have no samples, and
  an expensive fabric's sample may cost more.
- **Deducting 10 cm per sample:** overstates what a swatch uses (many come from one strip) and
  could make the last sellable cut unavailable.
- **Crediting the sample's price towards a later order:** needs personal discount codes; noted in
  #344.
