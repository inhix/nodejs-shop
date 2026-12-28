# 0050. Notes on orders: what the customer writes, and where it may go

- Status: Accepted
- Date: 2026-12-28

## Context

Customers want to ask for something with an order, such as fabric cut as one piece (#705). The text is typed by
anyone, guests included, and may hold personal data. Staff want to tell each other what they did about an order,
such as "called, no answer".

## Decision: the customer's note

**One optional text on the order,** `orders.customer_note`, up to 500 characters, sent with the checkout. It never
changes the price, the items or the delivery. It cannot be changed after the order is placed, as the fabric may
already be cut. It is part of what a repeated checkout is compared with (#182 H8).

**Who sees it:** the customer on the order page; staff at the top of the order, and as a mark in the list.

**Emails only to a confirmed address.** The confirmation email holds the note only when the customer confirmed that
address in their account. Otherwise anyone could make the shop send a text of theirs to a stranger (#476 U4).

**It goes nowhere else:** not to Nova Poshta, the payment providers, the fiscal receipt, the logs or the staff's AI
helper, which gets nothing a person typed (ADR 0038).

**Kept as long as the order.** The privacy policy names it.

## Decision: staff's notes

**Any number per order,** in `order_staff_notes`, up to 1000 characters each, newest first. Everyone with
`orders:read` sees them, everyone with `orders:write` adds them, whatever the order's status.

**No editing, and only the author deletes.** The text is then gone for good; who wrote it and when stays, so nobody
wonders about a gap. The audit log names the note, never its text.

**Only the admin API sends them,** as `staffNotes` of `AdminOrder`. The customer's `Order` has no such field, and a
test looks for the text in every answer the customer gets. They stay out of the same places as the customer's note.

## Consequences

- A guest finds the note on the order page, not in the email.
- A note does not hold up packing. If notes get missed, a confirmation can be added.

## Alternatives considered

- **A note per item:** more to fill in for a rare wish; one text can name the item.
- **One text per order that staff edit:** two people would overwrite each other, and nobody would know who wrote what.
- **Notes in the order's history:** they would sit between the status changes at the bottom of the page.
- **Editing until packing starts:** staff may read the note before the change. The customer writes to the shop instead.
