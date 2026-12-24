# Load tests

How fast the API answers with many customers at once, on a catalog far bigger than today's
(#446, step 7f). Run by hand with [k6](https://k6.io), not in CI: shared machines give unreliable
numbers. Local numbers find slow queries and wrong answers under pressure; they do not say what AWS
will carry. That is measured again on staging in Phase 8.

## Targets

With 100 customers active at once (owner's decision, #490):

- 95% of catalog and cart requests answer within 0.3 seconds, 95% of checkouts within 1 second;
- no server errors.

## Run them

Needs Docker, and a computer that does nothing else meanwhile. All scenarios take about 15 minutes.

```sh
pnpm load                                    # builds the API, then every scenario
pnpm load mixed last-item                    # only these
LOAD_CUSTOMERS=10 LOAD_SECONDS=10 pnpm load  # quick trial, says nothing about speed
LOAD_KEEP_STACK=1 pnpm load mixed            # leaves the shop running to look at a query
```

It starts a shop of its own (containers `shop-load-*`, API on port 4300) and removes it afterwards;
your own database and `pnpm dev` are not touched. The report, the raw numbers and the services' logs
are in `apps/e2e/.load/` until the next run. The command ends with an error when a target is missed.

The shop has 20,000 products with 80,000 variants in 40 categories, 20,000 past orders and 1,000
Nova Poshta branches (`apps/e2e/load/seed.ts`). Payments go to the fake bank.

## Scenarios

Customers wait 1 to 3 seconds between steps, as people do, and each has their own IP address.

| Scenario | What the customers do |
|---|---|
| `mixed` | 60% browse, 20% search while typing, 10% fill a cart, 10% order. The targets are about this one |
| `browse` | home, a category, filters, the next page, a search, a product |
| `suggest` | type a search letter by letter, then open the results |
| `cart` | open two products, add them, change a quantity |
| `checkout` | fill a cart and order: half by card up to the bank's page, half cash on delivery |
| `last-item` | everyone orders the last piece in the same second: exactly one order may be placed |
| `shared-ip` | 10, 25, 50, then 100 customers behind one address, as with mobile operators: how many requests do the limits per IP refuse (ADR 0014)? |

Not covered:

- **The storefront itself.** k6 calls the API directly, as the storefront does. The storefront keeps
  some answers for a while, so real customers cause fewer API requests than these do.
- **Sign-ups.** Their limit, 10 an hour per IP, needs no measuring: the 11th person behind one
  address is refused.
- **Images,** which come from storage and CloudFront.
