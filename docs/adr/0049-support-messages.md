# 0049. Customers' messages are stored and sent to staff by email

- Status: Accepted
- Date: 2026-12-28

## Context

Customers should be able to write to the shop from its contacts page (#695). Later steps of customer support
(#620) add a list of requests in the admin, "call me back" and a chat. Nothing should be built twice, and a
message must not get lost when email is down.

## Decision

**A `support` module with the table `support_messages`.** The route stores the message and writes
`support.message_received` in one transaction, then answers. The later steps build on this module.

**Staff get the message as an email** to `SUPPORT_EMAIL`, from the queue like every email (ADR 0023). Its
reply address is the customer's, so staff answer from their mailbox. The event and the logs hold only the
message's ID.

**Nothing is sent to the customer's address by the shop.** It is typed and never confirmed, so a confirmation
would let anyone make the shop write to strangers.

**The order number is what the customer typed,** not a reference. The email says so and reminds staff to make
sure who is writing before they tell anything about an order.

**Against spam:** 5 messages an hour per IP address, counted in memory while Redis is down, and a hidden field
in the shop's form. No captcha.

**Kept for 90 days,** then deleted by a daily job.

## Consequences

- The answers are only in the mailbox until the admin has its own list.
- Customers behind one address of a mobile operator share the limit. The other ways to reach the shop are on
  the same page.
- An email that cannot be sent for three days is given up (ADR 0023); the message itself stays in the table.
- Deleting an account does not delete the messages: they are not tied to an account and go after 90 days.

## Alternatives considered

- **Only an email, nothing stored:** less personal data, but the text would have to go through the outbox and
  the queue, or be lost in an outage.
- **The list in the admin at once:** more to build before launch; the owner chose email first.
- **A captcha:** sends visitors' data to another company and costs real customers time. Can be reconsidered if
  spam gets through.
