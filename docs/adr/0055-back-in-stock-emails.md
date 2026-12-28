# 0055. An email when a sold-out variant is back

- Status: Accepted
- Date: 2026-12-28

## Context

Customers should be able to ask for an email when a sold-out colour or size is back (#751). Fabric is sold by
length, orders give stock back when they are cancelled or not paid, and guests buy as often as customers with
an account. A stranger's address can be typed in by anybody.

## Decision

**A table `back_in_stock_requests` in the catalog:** variant, address, language of the page. Asking again
replaces the row and gets the same answer, so nobody can find out who waits. Only a variant on sale that
cannot be ordered now is accepted.

**"Back" means worth coming for:** one piece, or 3 metres of fabric (the same limit as "running out" in the
admin), or the smallest cut when that is longer.

**A job looks at the stock every two minutes** instead of listening to events. It notes since when each
waited-for variant is available and clears that when it sells out again. After ten minutes it writes one
`catalog.back_in_stock` event per person; the email goes through the queue like every other (ADR 0023). The
stock is checked once more right before sending. If the variant has sold out by then, the person goes on waiting.

**Everybody who waits gets the email at the same time.** Nothing is put aside for them, and the email says so.

**The address is not confirmed.** It gets one email per request, at most 20 requests a day for one address and 30
an hour from one visitor. The email has a link that takes the address off every waiting list. The link
holds the address sealed with `ORDER_TOKEN_KEY` (AES-256-GCM), so nothing is stored for it.

**The address is deleted** once the email is sent or refused for good, when the account with this address is
deleted, and after six months at the latest. Events and logs hold only the request's ID.

## Consequences

- The email comes 10 to 14 minutes after the stock does.
- Goods that are back for less than two minutes may never be noticed. That is what we want.
- Someone who waits for a length of 2 metres is not told about 2.5. They see it on the product's page.
- The stop link stops working when `ORDER_TOKEN_KEY` and its previous value are both replaced. By then the address
  is usually deleted anyway.
- An email that cannot be sent for three days is given up (ADR 0023). The request is then deleted after six
  months, or replaced when the person asks again.

## Alternatives considered

- **Listening to `stock.moved` and `catalog.changed`:** faster, but it needs a delay of its own, and has to
  cover every way a variant can come back (stock, price list, product or category on sale again).
- **A few people at a time, or goods put aside for them:** fairer when little comes back, but much more to
  build and to explain. Can be added when it is needed.
- **Confirming the address first:** safest against misuse, but many would never open the first email, and that
  email would be unwanted too.
- **Only for customers with an account:** most orders come from guests.
