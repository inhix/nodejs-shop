# 0036. Popular fabrics by number of buyers

- Status: Accepted
- Date: 2026-12-24

## Context

The home page should show "Популярні тканини" (#344, #408) from real sales. Orders belong to the
orders module and products to the catalog, and neither may read the other's tables (ADR 0001).
Who bought what is personal data; the ranking does not need it.

## Decision

**A fabric is as popular as the number of different customers who bought it** in the last 90 days.
Metres and money do not matter, and a customer counts once per fabric. A customer is a phone
number, the one thing every order has, guests' too.

**What counts:** orders in `confirmed` (cash on delivery accepted), `paid`, `fulfilling`,
`shipped`, `delivered` or `completed`. An order that is later cancelled, returned or refunded
stops counting at the next run. Samples do not count.

**What is shown:** fabrics in stock with at least 3 customers. The API never says how many bought
one. The storefront decides whether there are enough for a block.

**Counted every hour** into the catalog's `product_popularity`, by one statement. Orders exports
the query (`OrdersService.fabricBuyers`), as inventory does with `availableQuantities`; the
catalog counts inside it. Phone numbers never leave the database, and only the number is stored.

## Consequences

- The list is up to an hour behind.
- Someone buying with two phone numbers counts twice. A person could place cash-on-delivery orders
  from 3 numbers to push a fabric; cancelling or not collecting them takes it off again.
- A shop with few sales shows no popular fabrics.

## Alternatives considered

- **All sales ever**, as Shopify and WooCommerce do: old bestsellers stay on top for years.
- **Metres or money sold:** one large order would beat many customers.
- **Counting from order events:** the count would need every cancellation and return undone, and
  purchases would still have to be dropped after 90 days. Counting again is simpler and repairs
  itself.
- **Counting on each request:** reads 90 days of orders for every home page.
