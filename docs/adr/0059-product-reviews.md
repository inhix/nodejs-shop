# 0059. Reviews: anybody may write one, staff check each, and only a proven purchase has the badge

- Status: Accepted
- Date: 2027-01-02

## Context

Customers want to read what others say about a fabric, and the shop wants stars in the catalog and in
search results (#822). Shops differ in who may write: only buyers, or everybody. The owner chose
everybody, with a badge "Покупку підтверджено" for those who bought.

A badge is worth something only if nobody can get it for free. Most orders here are placed by guests, who
have no account to check. An email address proves nothing: anybody can type it, and an answer that
differs for a customer's address would tell strangers who shops here.

## Decision

**A module of its own, `feedback`,** owns `product_reviews` and `review_photos`. Questions about products
will join it later.

**Who wrote it** is one of three, and they are never mixed up:

- an account: its own orders count, and guest orders with its address once the address is confirmed;
- the holder of an order's link: the order ID sealed with `ORDER_TOKEN_KEY` (AES-256-GCM, for this use
  only). Only the order's own page and the review email hand it out;
- a visitor who types a name and an email. The address is never looked up among the orders, and the answer
  is the same whatever it is.

**The badge** needs an order that was delivered or completed and has the product in it. Samples, returned
and refunded orders do not count. A link that proves nothing is refused out loud, so that no buyer loses
the badge without noticing.

**One review per product and person.** A newer one replaces the one that still waits. One that customers
already see stays until staff allow the new one. A confirmed account and a guest order with its address
are one person. A typed address is always kept apart, so nobody can push out a review by typing its
writer's address.

**Staff check every review** before anybody sees it, also those with the badge. They choose which photos
are shown (ADR 0060), may answer under it, and may take it back. Every step is in the audit log, without
the text.

**When an account is deleted,** stars and text of what customers see stay, without the name, and the
photos go. Everything not shown is deleted. A refused review is deleted after 90 days.

**No captcha.** Limits per IP, a hidden field that only programs fill in, and the check by staff are
enough, as with the contact form (ADR 0049).

## Consequences

- Staff have daily work. Reviews wait until they do it.
- Somebody with two addresses can send two reviews. Staff see both.
- After `ORDER_TOKEN_KEY` was replaced and the previous one removed, older review links no longer prove a
  purchase. The form then asks for an email, and the review has no badge.
- Whoever gets a buyer's link can write in the buyer's place, as with the order's own link. They see
  nothing of the order.

## Alternatives considered

- **Only buyers may write:** no false reviews of strangers, but a new shop would wait long for the first
  ones. The owner decided against it.
- **The badge for an address that has an order:** simple for guests, and free for everybody who knows a
  customer's address.
- **A confirming email to every visitor:** keeps out false addresses, but it loses most writers and sends
  mail to addresses strangers type. Staff check the text anyway.
- **A service for reviews (Trustpilot and others):** no work here, but customers' data leaves the shop, and
  it costs money every month.
