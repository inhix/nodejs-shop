# 0023. Email and notifications: SES in production, Mailpit locally

- Status: Accepted
- Date: 2026-12-15

## Context

Phase 4 starts sending email: order confirmations (with the guest's order link, #236 C3),
payment, shipping, cancellation and refund messages, email verification (4k), and alerts to
staff (excess payments, `reversed` updates, failed receipts and refunds). CLAUDE.md fixes the
rules: emails are side effects, so they go through the outbox and queued, idempotent jobs; a
failing email service never blocks an order; logs never hold full personal data. It also says
local SES emulation is decided in an ADR when first needed: this is that ADR.

Facts from `docs/vendor/aws/ses.md` and `docs/vendor/mailpit/send-api.md`:

- **SES v2 `SendEmail` has no idempotency key**; a retried call can send twice.
- SES accepts a message to a suppressed address "but doesn't send it", with no error.
- New accounts are in the **sandbox** (verified recipients only, 200 a day, 1 a second); leaving
  it needs the live website and up to 96 hours.
- With API v2, bounces and complaints reach us only through a **configuration set** event
  destination (per-identity SNS topics are v1 only).
- Accounts go under review at a **5% bounce or 0.1% complaint** rate.
- Throttling and 5xx errors are worth retrying; content and account errors are not.
- **Mailpit** (`axllent/mailpit:v1.34.1`) catches mail locally and has an HTTP send API
  (`POST /api/v1/send`, JSON, no auth by default).

Decisions already taken in #236: SES through `@aws-sdk/client-sesv2` with the ECS task role in
production (new dependency, approval in 4j), Mailpit locally through its HTTP API with `fetch`
(10); staff alerts by email to `STAFF_ALERT_EMAIL` (14).

## Decision

### Module

The `notifications` module owns the email pipeline: templates, the sent-email record, the
`notifications` queue and the senders. Other modules never send email; they write outbox events,
and notifications consumes them.

### Sender interface

Code depends on `EmailSender.send(message)`, where `message` is provider-neutral (from, to,
reply-to, subject, text, HTML, tags). Two implementations, chosen by configuration:

| Sender | Where | How |
|---|---|---|
| `SesEmailSender` | production, staging | `SendEmail` through `@aws-sdk/client-sesv2`, credentials from the ECS task role, `ConfigurationSetName` set |
| `MailpitEmailSender` | development | `POST {MAILPIT_URL}/api/v1/send` with `fetch` |

Tests use a fake sender in unit tests and mock SES at the HTTP level in integration tests;
they do not run Mailpit. Docker Compose adds the Mailpit service, port 8025 bound to
`127.0.0.1`, image tag pinned like Postgres and Redis.

### Sent-email record and idempotency

The `email_messages` table holds one row per email we intend to send:

| Column | Notes |
|---|---|
| `id` | UUIDv7 |
| `dedup_key` | Unique: `{eventId}.{template}`, or `{purpose}.{entityId}.{n}` for emails not caused by an event (e.g. a verification resend) |
| `template` | e.g. `order_placed`, `email_verification`, `staff_alert` |
| `locale` | `uk` \| `en` |
| `recipient_hash` | SHA-256 of the lowercased address, for lookups without storing it in clear |
| `status` | `pending` \| `sent` \| `failed` |
| `provider_message_id` | SES `MessageId` |
| `sent_at` | |

The job (one per consumer event, job ID `{eventId}.{consumer}`, ADR 0018):

1. Inserts the row with `ON CONFLICT (dedup_key) DO NOTHING`; if the existing row is `sent`, it
   stops.
2. Reads the current state through the owning module's service (events carry IDs only), renders
   the template, and sends.
3. Stores `provider_message_id` and `sent`.

Retries: throttling (`TooManyRequestsException`, `ThrottlingException`) and 5xx are retried with
the default backoff; every other SES error fails the job at once (unrecoverable) and is logged.
*Amended by #476 (U2), 2026-12-25: only a refusal of the message itself is final, and an hourly job
goes on after the retries; see "Late emails" below.*
**Accepted risk:** if SES accepts a message but the answer is lost (timeout), the retry sends it
again. A rare duplicate email is better than a lost order email; the record makes this the only
duplicate path. *Amended by #476 (U7), 2026-12-25: a second one, saving `sent`, is nearly closed;
see "The email is out, but its row is not saved" below.*

The address itself is not stored in `email_messages`; it is read from the order or user when
sending. Logs carry the template, the row ID and the hashed recipient, never the address.

### Templates

- Plain TypeScript functions per template and locale that return subject, text and HTML; no
  template engine dependency. Every email has a text part.
- The locale is the order's or user's locale (`uk` default, `en` second).
- Money is formatted with `Intl.NumberFormat('uk-UA', { style: 'currency', currency })` from
  kopiykas; values are escaped in HTML.
- Links point to `STOREFRONT_URL`. The guest order email carries the guest order link with its
  token (#236 C3); the token is never logged.

### Which events send which email (Phase 4)

| Event | Email |
|---|---|
| `order.placed` | Order confirmation (guest: with the order link) |
| `order.paid` | Payment received, with the receipt link once issued |
| `order.confirmed` (#476 U8) | A card order switched to cash on delivery: nothing to pay by card any more |
| `order.shipped` | Parcel on its way, waybill number |
| `order.cancelled` | Order cancelled |
| `order.refunded` | Money returned |
| `payment.excess` | Your payment is being returned, and why (#433, see #265 below) |
| `payment.excess`, unrequested `reversed`, receipts or refunds failed for good, `shipment.needs_check` (ADR 0020) | Staff alert to `STAFF_ALERT_EMAIL` |
| `user.password_changed` (#588) | Your password was changed: when, and how to set a new one if it was not you |
| `user.second_factor_limit_reached` (#477 V5) | Staff alert: 5 wrong second-factor codes on a colleague's account, named by its email address (ADR 0037) |
| `user.staff_password_guessed` (#678) | Staff alert: 50 wrong passwords in an hour on a colleague's account, named by its email address (ADR 0014) |
| `user.verification_requested` (4k) | Verification link. The event carries the user ID only; the job asks `UsersService` for a fresh token when it sends, so no raw token is ever stored in the outbox or Redis |

### Bounces and complaints

- **Phase 4:** rely on the SES account suppression list (on by default for `BOUNCE` and
  `COMPLAINT`). A suppressed address gets no mail and we see no error, which is acceptable for
  transactional mail.
- **Phase 8:** with the infrastructure, Terraform creates the configuration set, its SNS event
  destination and a bounce/complaint consumer that marks addresses on our side, plus a CloudWatch
  alarm well below the 5% and 0.1% review thresholds. Added to the launch checklist (#184).
  *Amended by #668, 2026-12-27:* no record on our side and no alarm, see "Email on AWS" below.

### Before launch (Phase 8, #184)

Domain identity with Easy DKIM, custom MAIL FROM and DMARC (`p=none` first), production access
request (needs the live site), IAM policy `ses:SendEmail` limited by `ses:FromAddress`.

## Consequences

- Email never blocks an order; an SES outage only delays mail, and failed jobs stay visible.
- Development sees every email in Mailpit's UI without AWS credentials.
- A rare duplicate email is possible after an SES timeout, and an email SES refuses for 3 days is
  given up (*amended by #476 (U12), 2026-12-25; before, this said that no email can be lost*).
- Until Phase 8, bounces are invisible to us; SES still protects our reputation by suppressing
  bad addresses.
- Writing templates in TypeScript keeps them typed and testable, but designers cannot edit them
  without a developer.

## Alternatives considered

- **SMTP with nodemailer, everywhere:** one transport for SES and Mailpit, but SES SMTP needs
  static credentials instead of the task role, plus another dependency.
- **LocalStack for SES locally:** emulates the real API, but is heavy, and its captured mail is
  harder to look at than Mailpit's UI.
- **Logging emails to the console in development:** no new service, but HTML emails cannot be
  checked by eye.
- **Never retrying after a timeout:** no duplicates, but emails lost whenever SES is slow.
- **SES templates:** keep markup out of code, but tie templates to AWS and make local rendering
  and tests harder.
- **Building the SNS bounce endpoint in Phase 4:** complete earlier, but it cannot be tested end to
  end without the AWS setup that comes in Phase 8.

## Amendments

### #263 (PR 4j-1, approved 2026-12-16)

- **Settings.** `EMAIL_SENDER` (`ses` | `mailpit`; unset sends nothing), `EMAIL_FROM`,
  `EMAIL_FROM_NAME`, `MAILPIT_URL`, `SES_REGION`, `SES_CONFIGURATION_SET` (sent only when set,
  until Phase 8 creates it). A sender needs `EMAIL_FROM` and `STOREFRONT_URL`; production refuses
  anything but `ses`. *Amended by #476 (U3), 2026-12-25:* also `SUPPORT_EMAIL`, see below.
- **The SDK** is `@aws-sdk/client-sesv2` pinned at 3.1178.0, the version of the AWS SDK packages
  the API already uses (`client-s3`), so the SDK's shared core is installed once; Renovate moves
  them together. `maxAttempts: 1`: the job's backoff (ADR 0018) does the retrying.
- **Guest order link:** `{STOREFRONT_URL}/orders/{id}#token={token}`. The token sits in the URL
  fragment, which browsers never send to a server, so it stays out of server logs and `Referer`.
  The worker opens the sealed copy kept a day after checkout, so production now requires
  `ORDER_TOKEN_KEY` in the worker too. If it is already gone, the email links without the token
  and tells the guest to open it in the browser they ordered from (there is no order lookup yet).
  The storefront page that reads the fragment comes with the storefront phase.
- **Retry classes** are decided by the SES error name (throttling, `InternalFailure`,
  `ServiceUnavailable`, `RequestTimeoutException`), a 5xx, or no answer; anything else marks the
  row `failed` with the error name and is not retried. *Amended by #476 (U2), 2026-12-25: the other
  way round, see "Late emails" below.*
- **Mailpit** runs in Docker Compose (`axllent/mailpit:v1.34.1`, `127.0.0.1:8025`).

### #265 (PR 4j-2, approved 2026-12-16)

- **Customer emails** through `OrderEmails` (the order link as in #263): `order.paid` (the fiscal
  receipt comes from Checkbox separately), `order.shipped` (waybill number, pickup point),
  `order.cancelled` (an unpaid order), `order.refund_pending` (a paid order cancelled says the
  money will be returned; a parcel back with the shop is a received return), `order.refunded`
  (amount, card or bank transfer). Staff's cancel reason is never shown; refunds promise no
  number of days. No "parcel arrived" email: Nova Poshta texts the recipient.
  *Amended by #433 (R9), 2026-12-25:* `payment.excess` emails the customer as well: how much came in,
  why the order could not use it (paid already, cancelled, or switched to cash on delivery), that all of
  it goes back, and that two fiscal receipts follow. Before, they got two receipts and no word why.
  *Amended by #433 (R7), 2026-12-25:* the confirmation names each line with its variant ("Льон,
  синій"), and so does the fiscal receipt: two colours of one fabric looked the same.
- **Staff alerts** to `STAFF_ALERT_EMAIL` (required in production) in Ukrainian, with the order
  number, amounts, reasons and record IDs, never customer contact details: `payment.excess`,
  `refund.succeeded` with reason `manual`, and two new events written in the transaction that
  marks the row failed, `refund.failed` and `fiscal_receipt.failed`. Jobs that run out of
  retries alert in 4m.

### #267 (PR 4k-1, approved 2026-12-16)

- **Verification email:** `user.verification_requested` is written at registration (in its
  transaction) and by `POST /me/email-verification` (one a minute and five a day per user,
  counted in memory while Redis is down since #484, ADR 0014). The job makes the token as the email is sent: `EmailService`
  calls a template's render only for an email not sent yet, and render may be asynchronous, so a
  retried job never replaces the token in a link already delivered. Only the token's SHA-256 is
  stored, with a 24-hour expiry; a new one replaces the old; `POST /auth/verify-email` uses it
  once. Link: `{STOREFRONT_URL}/verify-email#token=…` (fragment, as for order links).
  *Amended by #476 (U4), 2026-12-25:* this email never carries a name, see below.
  *Amended by #476 (U1), approved 2026-12-24:* anyone can sign up with an address that is not
  theirs, and a link that confirmed without asking who opened it gave the stranger's account the
  owner's guest orders. The link now works only in a session of the account it was sent for: 401
  without one, 403 `verification_for_other_account` in another, and it stays usable. Confirming a
  password reset verifies the email as well, since that link was emailed too, and ends every
  session, so the owner of an address can always take the account back.
  *Amended by #476 (U9), 2026-12-25:* a used link opened again answers 204, not
  `invalid_verification_token`, in an account whose email is confirmed: what the person came for is
  true, and "invalid" sent them to ask for a new email that is refused. The token itself still
  works once. A live link of another account is still 403, and a used one tells an account that is
  not confirmed that it is invalid.
- **Staff roles need a verified email:** moving a user up (customer to staff or admin, staff to
  admin) is refused with `email_not_verified`; moving down never is; current staff keep their
  roles. The admin created or promoted by the bootstrap command is marked verified.
- **An email change** (no such feature yet) must clear `email_verified_at` and any pending reset
  link (it would verify the new address), and send a new link.


### Claiming an email before sending it (2026-12-18)

- Step 1 above inserted the row and read its status, but nothing stopped two runs of the same job
  (BullMQ re-running a job it thinks stalled, or more than one notifications worker) both
  sending a `pending` email. A run now **claims** the row first, with one conditional `UPDATE`
  that moves `updated_at` past `created_at`; it succeeds only while the row is `pending` and free
  (`updated_at` still equals `created_at`) or its claim is older than `SEND_LEASE_MS` (2 minutes).
  A run that finds the email claimed throws, so its job retries after the backoff and then finds
  it `sent`.
- A retryable failure (throttling, 5xx, no answer, a render that throws) releases the claim, so
  the retry sends at once. A run that dies mid-send leaves its claim to expire; the job's
  fifth attempt (about 2.5 minutes after the first, ADR 0018 backoff) is past it.
- The lease must outlast a send: Mailpit's request is cut at 10 s, and the SES client now has a
  10 s request timeout (it had none). No new column: `updated_at` holds the claim.

### Late emails (#476 U2 and U5, #433 R6; Q2 approved 2026-12-24)

*Amended by #476 (U2, U5) and #433 (R6), 2026-12-25:* an email was lost after about 21 minutes of
SES being down, and at once after an account error (paused, a missing DNS record, a 403), although
this ADR promised that an outage only delays mail.

- **What is final.** Only `MessageRejected` and `BadRequestException`, the refusals of this message
  or its recipient, unless their text names an account problem (`docs/vendor/aws/ses.md`). Every
  other error, known or not, means "try later".
- **The hourly job** `notifications.send_late_emails` takes the emails still `pending` 30 minutes
  after they were first tried (their own job has given up by then), for 3 days. After that they are
  `failed` with the reason `gave_up`, and an error is logged. It covers staff alerts too. After 5
  unsent emails in a row it stops until the next hour.
- **Nothing is stored to do this.** The dedup key names the event, which the outbox keeps for 7
  days, and the job that consumes the event builds the email again. So no address, text or link is
  kept, a link's token is made anew as the email is sent, and the claim still keeps an email
  from going out twice.
- **Links somebody waits for** are not sent once the request is older than the link would live: 1
  hour for a password reset, 24 hours for an email confirmation. By then the person has asked again
  or given up. Nor are they sent when a newer email of the same kind to the same address exists,
  because a new token would kill the link in it. *Amended by #427 (O3), 2026-12-25:* "newer" is the
  order of the requests, not of the first runs: a request whose first run was held up sends
  nothing either once a later one was served.
- **Order emails are checked against the order as it is now,** in one place, `OrderEmails.send`
  (ADR 0018). A confirmation goes out until the parcel is delivered, never for a cancelled order;
  "payment received" while the order is paid or being prepared; "on its way" only while it is. A
  cancellation or a received return goes out after the refund too, then without the promise of
  money, because a refund can finish before the email does.
- An email with no reason left is `failed` with the reason `outdated`. No new status or column.
- **Still possible:** SES taking an email whose answer is lost is retried for longer, so in the
  worst case more than one duplicate. The alarm that does not depend on email is on the launch
  list (#184).

### Reply address, names and the sender's name (#476 U3, U4, U6; Q3 approved 2026-12-24)

*Amended by #476 (U3, U4, U6), 2026-12-25:*

- **Reply address (U3).** Emails tell customers to answer, but came from `no-reply@` with no other
  address. `SUPPORT_EMAIL`, the shop's support address, is now the `Reply-To` of every email,
  staff alerts included. The API and the worker refuse to start with `EMAIL_SENDER=ses` and no
  `SUPPORT_EMAIL`, in every environment. With `mailpit`, which production refuses, it defaults to
  `support@shop.localhost`, so an older `.env` keeps working; nothing sent there leaves Mailpit.
- **No links in names (U4).** Anyone could sign up with somebody's address and a first name such as
  "You won, see evil.example", and the shop emailed it. A name for a new account, or a changed
  one, has Latin or Cyrillic letters, accents, apostrophes, hyphens and spaces only: no dots,
  slashes or digits. An account that already has another name keeps it: signing in and saving
  other fields work, also when the form sends the old name again. Checkout was already stricter
  (Ukrainian letters only, ADR 0020).
- **No name to an unconfirmed address (U4).** Words without a link are still a stranger's text. So
  an email greets by name only when the address is the confirmed one of the account: never the
  confirmation email, a password reset only once confirmed, and an order email only when the
  order belongs to an account and went to its confirmed address. **Guests are greeted without
  a name.** Emails carry no other text typed by a visitor.
- **The sender's name (U6)** goes to SES as MIME encoded words when it is not plain ASCII
  (`docs/vendor/aws/ses.md`). Not tried against the real SES yet; one real email before launch
  is on the list (#184).
- **Alternative considered:** search names for links. Mail programs turn many forms of text into
  links, so a list of what a name may have is safer than a list of what it may not.

### Duplicates, the switch to cash on delivery, and SES texts (#476 U7, U8, U11)

*Amended by #476 (U7, U8, U11), 2026-12-25:*

- **The email is out, but its row is not saved (U7).** When Postgres failed just after SES took an
  email, the retry sent it again, and a link in the first one was dead by then. Now the worker
  remembers in memory that the email is out, and the retries, the hourly job included, only save its
  row. The claim is kept, so no other worker sends it while the lease lasts. **Still possible:** the
  worker stops, or another one takes over the retry after the lease, before the row could be saved.
  Then the email goes out twice, which stays better than losing it.
- **Switching to cash on delivery sends an email (U8),** on `order.confirmed`, which only the switch
  writes. Before, the customer's last email still said "pay by …, or the order will be cancelled".
  It says that no card payment is needed, what to pay and where. It goes out while the order is
  confirmed, being prepared or on its way.
- **SES's own text never leaves the sender (U11).** It may repeat the customer's address, and the
  logger writes the message of an error's `cause` too. The error keeps SES's error name, the HTTP
  status, the request ID (AWS support finds the call by it) and, when the text is about the account,
  which of the known problems it is.
- **Alternative considered for U7:** a status `sending` in the table. After a crash it would only say
  that nobody knows whether the email went out, and the choice between twice and never stays.

### Records of emails are deleted after 90 days (#476 U10, approved 2026-12-25)

*Amended by #476 (U10), 2026-12-25:* rows of `email_messages` were never deleted, and their plain hash
can be matched to an address one already knows.

- `notifications.delete_old_emails` (daily, `housekeeping` queue) deletes rows older than 90 days, 1,000
  at a time, whatever their status. The privacy policy names the period, in both languages.
- **Nothing needs an older row.** The hourly job looks back 7 days, as long as the outbox keeps the
  event, and a failed job can be run again by hand for 30 days. A test compares the periods. A row a run
  has claimed right now is left for the next day: without it, a second run would send the email again.
- The age is read from the UUIDv7 `id`, so the primary key serves the query and no index was added.
- **Alternative considered:** a keyed hash that cannot be matched to an address. It would still need a
  period, and looking up an email after the key changes would fail.

### Email on AWS, for staging only (#668, approved 2026-12-27)

The real shop does not use AWS (ADR 0043) and will send over SMTP (#647). So this is smaller than planned
above:

- **The email domain is `staging.<domain>`, in `infra/dns`.** Confirming it can take three days, and staging is
  destroyed after use. The domain itself gets no records: its email belongs to the real shop.
- **DKIM, SPF and DMARC.** DMARC says `reject` from the start, not `none` first: that is for finding senders
  one has forgotten, and nothing else ever sent from this name.
- **Bounces and spam reports** go to the owner by email. The shop does not record them: that would work with
  SES only. SES does not write to such an address again. An alarm on a percentage would go off at the
  first bounce, with so few emails.
- **Only the worker may send,** and only from `EMAIL_FROM`.
- **The account stays in SES's sandbox:** 200 emails a day, to confirmed addresses only.
- *Not tried on AWS yet:* step 8k (#589).

### The shop's design (#821, approved 2027-01-02)

*Amended by #821, 2027-01-02:* emails to customers have the shop's logo, colours and contacts, see
[ADR 0062](0062-design-of-customer-emails.md). Still plain TypeScript functions, still with a text part.
