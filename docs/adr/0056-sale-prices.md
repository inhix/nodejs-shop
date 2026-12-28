# 0056. Sale prices that start and end by themselves

- Status: Accepted
- Date: 2026-12-29

## Context

Staff want to sell some goods cheaper for a while (#752), with the old price crossed out. Prices are read by
the product page, the catalog with its filters and sorting, category tiles, the cart, the checkout and the data
for search engines. A price that differs between two of them would be the worst outcome. Discount codes exist
already and take something off the whole order.

## Decision

**A sale is three columns of the variant:** the price during it, its first day and its last day. All three or
none. The normal price stays where it was and is the old price that customers will see crossed out, so staff
never type an old price. The database refuses a sale that is not lower than the normal price.

**The price is worked out when it is read, not changed by a job.** `CURRENT_PRICE` in
`apps/api/src/catalog/sale-price.ts` gives the sale's price from its first to its last day, both included, in
Kyiv, and otherwise the normal price. Everything customers see or pay reads it, so all places change at the same
moment, and a stopped worker cannot leave a sale running.

**Both days are required.** A sale nobody remembers to end is not possible.

**The normal price stays above a sale that is on or planned.** A change that would break this is refused with
`sale_not_lower`, also in bulk editing. An ended sale is only a record. It goes away when a new normal price is not above it.

**Orders keep the price paid,** as before: the order's item copies the price of the moment. The checkout already
refuses a total that is not the one the customer saw (`price_changed`), which also covers midnight.

**Discount codes work on top,** for the whole order as before. Samples have a price of their own and no sales.

**The shop shows** the old price crossed out, how much lower the new one is in whole percent, rounded down so
that it never promises too much, and the last day. The API works these out. `/sale` is the catalog with
`onSale=true`, where each product is shown with its cheapest variant on sale. The menu links to it only
while something is on sale; starting or ending a sale therefore renews every page of the shop, not only the product's.

**Bulk editing** (ADR 0051) gives a sale to up to 200 products: a percent or an amount off the normal price,
rounded to a whole hryvnia, or one price for all, and the days. The new sale replaces the one a variant has;
"Прибрати знижку" ends those that are on or planned.

**A job one minute after midnight** tells the storefront to forget its pages when a sale started or ended.
Without it, pages would show the old price for up to five minutes. The cart and the checkout are never late.

## Consequences

- A new query that shows a price must use `CURRENT_PRICE`. Reading `price_amount` there would be a mistake.
- A variant has one sale at a time; the next one can be entered when the present one is over or replaced.
- Sales last whole days. A sale of some hours would need times instead of days.
- What a price was on some past day is only in the audit log.

## Alternatives considered

- **A job that changes the price and changes it back:** every reader stays as it is, but the price is wrong
  whenever the job is late, and the normal price must be kept somewhere anyway.
- **A table of sales with their products:** good for campaigns with a name. More to build and to join in every
  price query; it can still be added in front of these columns.
- **An "old price" field typed by staff:** simple, but it invites made-up old prices and never ends by itself.
