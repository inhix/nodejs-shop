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
- **Sign-ups.** Their limit, 30 an hour per IP, needs no measuring: the 31st person behind one
  address is refused.
- **Images,** which come from storage and CloudFront.

## Results

Results 1 to 3 are from before #557, which raised searches and filters from 120 to 300 a minute per
IP. `shared-ip` refuses more than the real shop does, see ADR 0024.

### 4. Speed review, after sale prices and "sold out last": 2027-01-01

`main` at d6882eec, all scenarios except `shared-ip`, one run each. Same computer and settings as below,
with a few desktop apps open and little free memory. The shop's own worker ran; it stopped at the start
before, without a word in the report, when another shop used port 3000. 95% of requests answered
within (ms):

| Request | `mixed` | `mixed` without the answers the storefront keeps | Target |
|---|---|---|---|
| Category page: products | 1,191 | 478 | 300 |
| Category page: filter counts | 173 | 119 | 300 |
| Filtered products | 1,605 | 364 | 300 |
| Search results | 584 | 500 | 300 |
| Category list | 1,324 | (kept) | 300 |
| Suggestions while typing | 615 | 436 | 300 |
| Product page | 746 | 408 | 300 |
| Add to cart | 894 | 555 | 300 |
| Checkout | 1,347 | 177 | 1,000 |

- `cart` and `checkout` alone meet every target (checkout: 46 ms). `last-item`: one order placed, 99 told
  it was sold out. No server errors in any scenario.
- The second column leaves out the category list, popular fabrics and popular searches, which the
  storefront keeps for five minutes. It is closer to what customers feel.
- The sale price works out the day in Kyiv again for every variant. Worked out once per query, alone: the
  category list takes 89 ms instead of 152, the whole catalog by price 173 instead of 285.
- The search `LOAD-12` weighs on the suggestions: every SKU of this shop starts with `LOAD-`, so its
  first letters match half the shop (277 ms, other searches 20 to 60).

### 3. After the review fixes, before and after 7g: 2026-12-25

`main` at 5c5ba38a, all scenarios, then the suggestions fix of #548 at 33ee8277, only `mixed` and
`suggest`. Same computer and settings as below, one run each, nothing else running. 95% of requests in
`mixed` answered within (ms):

| Request | After #503 (2.) | `main` | With #548 | Target |
|---|---|---|---|---|
| Category page: products | 154 | 924 | 182 | 300 |
| Category page: filter counts | 90 | 165 | 79 | 300 |
| Filtered products | 134 | 592 | 254 | 300 |
| Category list | 226 | 473 | **313** | 300 |
| Suggestions while typing | 589 | 663 | **344** | 300 |
| Product page | 126 | 356 | 106 | 300 |
| Add to cart | 219 | 575 | 169 | 300 |
| Checkout | 121 | 387 | 91 | 1,000 |

- **Suggestions:** matches are ranked first, and stock is read only until 4 products are found. The
  query takes 56 ms on average instead of 96, which also shortens the wait for everything else.
- **The category list** is why `main` was slower than after #503: its "from" prices now depend on stock
  (#539), so it reads the stock of the whole shop on almost every page view, 171 ms instead of 94. It is
  the same for every customer: the candidate for the cache of step 7h (#446).
  Since #553 the storefront's catalog pages use the list it keeps for five minutes, as the home page
  does. These tests call the API directly, so they do not show that.
- **When all 100 customers type at once** (`suggest`), suggestions still take 1,741 ms (1,721 on
  `main`). Half of them are answered within 624 ms instead of 883.
- `cart` and `checkout` alone meet every target (checkout: 48 ms). `last-item`: one order placed, 99
  told it was sold out. No server errors in any scenario.
- One run each: differences of a few dozen milliseconds are chance.

| Customers behind one address (`main`) | Requests refused |
|---|---|
| 10 | 6% |
| 25 | 54% |
| 50 | 76% |
| 100 | 86% |

### 2. After the first catalog fix: 2026-12-25

Commit b73e793 (#425 N4: stock and colours only for the products asked for, no JIT, 120 searches and
filters a minute per IP). Same computer and settings as below, one run of the scenarios that browse.
A few lint runs of a few seconds each overlapped with it; they can only have made it slower.
To be repeated after the other review fixes.

**With 100 customers, everything in `mixed` meets its target except the suggestions while typing.**
The shop answered 76 requests a second instead of 29. 95% of requests answered within (ms):

| Request | `mixed` before | `mixed` now | Alone now, in `browse` or `suggest` | Target |
|---|---|---|---|---|
| Category page: products | 5,344 | 154 | 28 | 300 |
| Category page: filter counts | 4,317 | 90 | 40 | 300 |
| Filtered products | 5,335 | 134 | 40 | 300 |
| Suggestions while typing | 5,640 | **589** | **2,029** | 300 |
| Product page | 5,622 | 126 | 16 | 300 |
| Add to cart | 7,593 | 219 | | 300 |
| Checkout | 2,581 | 121 | | 1,000 |

- **Suggestions** now take half of the database's time (0.1 seconds each): the first letters of a word
  match thousands of products, and all of them are ranked to show a few. Next step for 7g (#446).
- `suggest`, where all 100 customers type at once, still misses every target for that reason.
- No server errors, also not in `shared-ip`.

| Customers behind one address | Requests refused before | Now |
|---|---|---|
| 10 | 0% | 8% |
| 25 | 40% | 56% |
| 50 | 66% | 75% |
| 100 | 71% | 86% |

More is refused for two reasons: a faster shop lets people send more requests in a minute, and
searches and filters now have their own limit. The test makes the most of it, as every customer
searches and filters without a break. The limits are decided in 7i (#446).

### 1. Before the review fixes: 2026-12-24

`main` at 6d69053, one run. MacBook with Apple M1 (8 cores, 8 GB), which also ran k6, Postgres and
Redis; Node 26.13.1, Postgres 18.7 with its default settings, 100 customers, 60 seconds per scenario.
To be repeated after the open review fixes, above all #425 N4.

**The targets are missed as soon as people browse, and met without browsing.** 95% of requests
answered within (ms):

| Request | `mixed` | alone, in `browse` or `suggest` | alone, in `cart` or `checkout` | Target |
|---|---|---|---|---|
| Category page: products | 5,344 | 8,601 | | 300 |
| Category page: filter counts | 4,317 | 6,468 | | 300 |
| Suggestions while typing | 5,640 | 2,766 | | 300 |
| Product page | 5,622 | 7,458 | 13 to 59 | 300 |
| Add to cart | 7,593 | | 28 to 116 | 300 |
| Checkout | 2,581 | | 309 | 1,000 |

- **Why:** the two filter-count queries of a category page take 1.3 and 1.5 seconds each under this
  load, about 60% of all database time (72% in `browse`). They keep the database's processor and the
  API's 10 connections busy, so requests that need a few milliseconds wait in line. This is #425 N4.
- Next in line is the suggestions query: 0.24 seconds each, once per typed letter.
- **The last item:** 100 buyers in the same second, one order placed, 99 told it was sold out, all
  within 0.4 seconds.
- **No server errors in the first six scenarios.** In `shared-ip` 18 requests got a 500: they had
  waited 5 seconds for a database connection. The API should answer 503 "busy, try again" there, as
  it does for other database waits.

| Customers behind one address | Requests refused |
|---|---|
| 10 | 0% |
| 25 | 40% |
| 50 | 66% |
| 100 | 71% |

These are refusals by the limits per IP, mainly 600 requests a minute for everything together. In
the real shop more customers fit behind one address, because the storefront keeps some answers for a
while. On the other hand, a faster shop lets people send more requests in a minute.
