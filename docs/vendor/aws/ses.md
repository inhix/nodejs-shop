# Amazon SES (API v2): sending transactional email

Sources, all read on 2026-12-15 unless noted (AWS documentation; quotes are verbatim):

- SendEmail: https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
- SendEmail of API v1, and raw email (both read 2026-12-25, for the sender's name):
  https://docs.aws.amazon.com/ses/latest/APIReference/API_SendEmail.html and
  https://docs.aws.amazon.com/ses/latest/dg/send-email-raw.html
- Common errors: https://docs.aws.amazon.com/ses/latest/APIReference-V2/CommonErrors.html
- Sending errors (read 2026-12-25):
  https://docs.aws.amazon.com/ses/latest/dg/troubleshoot-error-messages.html
- Sandbox and production access: https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html
- Quotas: https://docs.aws.amazon.com/ses/latest/dg/quotas.html and
  https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas.html
- Identities: https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html
- Easy DKIM: https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dkim-easy.html
- Custom MAIL FROM: https://docs.aws.amazon.com/ses/latest/dg/mail-from.html
- DMARC: https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html
- Suppression list: https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html
- Notifications: https://docs.aws.amazon.com/ses/latest/dg/monitor-sending-activity-using-notifications.html,
  https://docs.aws.amazon.com/ses/latest/dg/configure-sns-notifications.html,
  https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html
- Enforcement: https://docs.aws.amazon.com/ses/latest/dg/faqs-enforcement.html and
  https://docs.aws.amazon.com/ses/latest/dg/reputationdashboardmessages.html
- IAM: https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html

Will be used by notifications (PR 4j: order emails, staff alerts), email verification (4k) and
the production setup (Phase 8). Decisions built on this file go in the email ADR (4b). Locally,
email goes to Mailpit instead (`docs/vendor/mailpit/send-api.md`).

## Basics

- API v2, region `eu-central-1` (all quotas, identities and sandbox status are per region).
- The API runs on the ECS task role; no SMTP credentials. SMTP is not used.
- Quotas count recipients, not messages. AWS advises against many recipients in one call: "we
  don't recommend that you send an email to multiple recipients in a single call to the
  SendEmail API operation". The shop sends one email per call, to one customer.

## SendEmail

`POST /v2/email/outbound-emails`.

| Field | Notes |
|---|---|
| `FromEmailAddress` | "The address that you specify has to be verified." Our `no-reply@<domain>` (domain identity) |
| `Destination.ToAddresses` | One address |
| `ReplyToAddresses` | Optional; the shop's support address (`SUPPORT_EMAIL`). "When the recipient replies to the message, each Reply-to address receives the reply." |
| `Content.Simple` | `Subject { Data, Charset }`, `Body { Text { Data, Charset }, Html { Data, Charset } }`. We render both text and HTML ourselves |
| `ConfigurationSetName` | "The name of the configuration set to use when sending the email." Needed to receive bounce and complaint events with v2 (see below) |
| `EmailTags` | `[{ Name, Value }]`, e.g. the email kind; travels with the events |

`Content` can also be `Raw` (a full MIME message) or `Template` (SES-stored templates); we use
neither.

Response `200`: `{ "MessageId": string }`, "A unique identifier for the message that is
generated when the message is accepted." Accepted is not delivered: "It's possible for Amazon SES
to accept a message without sending it" (for example a suppressed address, below).

**The sender's name must be ASCII.** The v2 page does not mention it; the v1 `SendEmail` page
(`Source`) and the v2 raw email page do: "the email address string must be 7-bit ASCII" and "If you
want to use Unicode characters in the "friendly from" name, you must encode the "friendly from"
name using MIME encoded-word syntax": `=?charset?encoding?encoded-text?=`, encoding `B` for
base64. RFC 2047 allows 75 characters for one such word; longer names take several, separated by
a space. We read this as applying to `FromEmailAddress` with `Content.Simple` too (#476 U6). What
SES does with an unencoded name is not documented. The subject needs no encoding by us: it has
its own `Charset`.

**No idempotency key:** the request has no client token. A job retried after a timeout can send
the email twice. Our own record of sent emails (designed in 4b) is the only guard.

### Errors

From SendEmail (all `400` unless noted):

| Error | Meaning | Retry? |
|---|---|---|
| `MessageRejected` | "…it contains invalid content." | No, unless its text is about the account (below) |
| `MailFromDomainNotVerifiedException` | "…the sending domain isn't verified." | Later (configuration) |
| `AccountSuspendedException` | "…permanently restricted." | Later (account) |
| `SendingPausedException` | "…currently paused." | Later (account) |
| `BadRequestException` | "The input you provided is invalid." | No |
| `LimitExceededException` | "There are too many instances of the specified resource type." | Later |
| `NotFoundException` | `404`, "The resource you attempted to access doesn't exist." | Later (configuration) |
| `TooManyRequestsException` | `429` | Yes, with backoff |

From the common errors page: `ThrottlingException` (`400`, "Your request rate is too high. The
AWS SDKs automatically retry requests that receive this exception."), `InternalFailure` (`500`,
"Try again later."), `ServiceUnavailable` (`503`, "Try again later."),
`RequestTimeoutException` (`408`, "Try again."). The docs do not label errors retryable; the
"Retry?" column is our reading of the descriptions. Retry decisions must use the error name, not
the status code (`ThrottlingException` is a `400`).

"Later" means the same email goes through once the account or its configuration is fixed (#476
U2). So only `MessageRejected` and `BadRequestException` are final; `AccessDeniedException` and any
name not listed here are "later" too.

The sending errors page lists messages without the error name each comes with. These are about the
account, whatever the name: "Email address is not verified. The following identities failed the
check in region …" (an unverified sender, or in the sandbox an unverified recipient), "Account is
paused" and "Configuration set does not exist". We read these texts in a `MessageRejected` or
`BadRequestException` as "later". The same page confirms the duplicate risk: a request "might time
out or return a server error after the email has already been accepted for delivery".

## Sandbox and production access

New accounts start in the sandbox, per region:

- "You can only send mail to verified email addresses and domains, or to the Amazon SES mailbox
  simulator."
- "a maximum of 200 messages per 24-hour period" and "a maximum of 1 message per second".

Leaving it: request production access (console, or `aws sesv2 put-account-details
--production-access-enabled --mail-type TRANSACTIONAL --website-url … --contact-language EN`).
"The AWS Support team provides an initial response to your request within 96 hours." Production
quotas are not fixed: they vary "based on your specific use case". The request needs the live
website URL, so it belongs to launch (Phase 8, #184).

Even in production, "you still have to verify all identities that you use as "From", "Source",
"Sender", or "Return-Path" addresses."

Other limits: 40 MB per message (v2 API, after base64), 50 recipients per message, non-sending
API actions "throttled at one request per second".

## Domain identity and authentication

- Domain identity: "You must have access to the domain's DNS settings." Once verified, any
  address under the domain can send.
- Easy DKIM (the default, 2048-bit): publish three CNAME records
  `{token}._domainkey.<domain>` → `{token}.dkim.amazonses.com` in `eu-central-1` (corrected
  2026-12-27; some other regions have their name in it:
  https://docs.aws.amazon.com/general/latest/gr/ses.html, "DKIM domains"). "It can take up to 72
  hours for changes to DNS settings to propagate." The identity becomes verified when all DKIM
  records are found.
- Custom MAIL FROM (for SPF alignment): a subdomain of the verified domain, not used for anything
  else, with exactly one MX `10 feedback-smtp.<region>.amazonses.com` and TXT
  `v=spf1 include:amazonses.com ~all`. If the MX is missing, SES either falls back to its own
  MAIL FROM or rejects the message with `MailFromDomainNotVerified`, depending on a setting.
- DMARC: TXT at `_dmarc.<domain>`, e.g. `v=DMARC1;p=quarantine;rua=mailto:…`. AWS recommends
  rolling out `p=none`, then `quarantine`, then `reject`. "A message passes DMARC if one or both
  of the described SPF or DKIM checks pass."

The domain is still an open question (PROJECT_BRIEF §12); DNS records belong to Terraform in
Phase 8.

## Suppression list

The account-level suppression list is on by default for accounts created after
2019-11-25, for both `BOUNCE` and `COMPLAINT`.

- Sending to a listed address: "SES accepts the message, but doesn't send it". No error code is
  documented; the send succeeds from our side.
- Only hard bounces are added. Suppressed sends count toward the daily quota, not toward the
  bounce and complaint rates.
- Entries stay until removed (`aws sesv2 delete-suppressed-destination`).
- In the sandbox, adding entries by hand and import jobs are not allowed.

## Bounces and complaints

Three ways to receive them: email forwarding, an SNS topic per identity, or event publishing
through a configuration set. Without any, SES forwards them to the Return-Path address. Using
more than one can produce duplicates.

**With API v2, use a configuration set.** Per-identity SNS topics are set only through the v1
API (`SetIdentityNotificationTopic`); the configure-SNS page says v2 "has no equivalent
operations". With v2 the SNS topic is an event destination of a configuration set, and "an event
destination only receives events for email that is sent with its configuration set", so every
send passes `ConfigurationSetName`.

The SNS topic must be Standard ("SES does not support FIFO type topics"), in the same region,
with a policy allowing `ses.amazonaws.com` to `sns:Publish` (conditions `AWS:SourceAccount`,
`AWS:SourceArn`). If publishing fails, "Amazon SES removes the configuration for that topic".

Notification body (top level `notificationType`, or `eventType` with event publishing):

- `mail.messageId`: "A unique ID that SES assigned to the message. SES returned this value to you
  when you sent the message." Links the event to our record of the sent email.
- `bounce`: `bounceType` (`Permanent`, `Transient`, `Undetermined`), `bounceSubType` (e.g.
  `General`, `NoEmail`, `OnAccountSuppressionList`, `MailboxFull`), `bouncedRecipients[]`
  (`emailAddress`, and `action`/`status`/`diagnosticCode` when a DSN is attached).
- `complaint`: `complainedRecipients[]` (`emailAddress`), `complaintFeedbackType` (`abuse`,
  `fraud`, `not-spam`, …), `complaintSubType`.
- "SES does not make ordering or batching guarantees" and "SES reserves the right to add
  additional fields": parse loosely.

### Enforcement thresholds

| Rate | Under review at | Sending may be paused at |
|---|---|---|
| Bounce | "5% or greater" | "10% or greater" |
| Complaint | "0.1% or greater" | "0.5% or greater" |

The bounce rate counts hard bounces; the complaint rate counts feedback-loop complaints. Rates
use a "representative volume", not a fixed window. Account status is `EnforcementStatus` from
`GetAccount` ("Don't use the SendingEnabled field that GetAccount returns for this purpose").
"SES does not emit an Amazon EventBridge event when it pauses or reinstates sending for your
entire account": pauses go to the AWS account email and AWS Health.

## IAM

- Action `ses:SendEmail` (v2). Resource: identity ARNs (e.g.
  `arn:aws:ses:<region>:<account>:identity/<domain>`) or `*`.
- Condition keys include `ses:FromAddress` and `ses:Recipients`. "StringLike" matching is case
  sensitive.
- The worker's task role gets `ses:SendEmail`, restricted with `ses:FromAddress`
  (`infra/modules/services/roles.tf`).

- **The recipient can matter too, in the sandbox.** AWS documents `Resource` as the sender's identity only,
  but one user whose policy allowed everything reports a refusal for "resource
  `arn:aws:ses:eu-central-1:...:identity/receiver.com`", the recipient's verified domain
  (https://stackoverflow.com/questions/63725466, read 2026-12-27). So our resource is `identity/*` and
  the limit is the sender's address. Check it on the first real email.
- An encrypted SNS topic needs a key of our own whose policy lets `ses.amazonaws.com` use
  `kms:GenerateDataKey*` and `kms:Decrypt`
  (https://docs.aws.amazon.com/sns/latest/dg/sns-key-management.html, read 2026-12-27). That page advises
  the condition `aws:SourceAccount`; SES's own page does not show it.

## Not used

SMTP interface, SES templates, raw MIME, contact lists and topics (marketing), dedicated IPs,
inbound email, Virtual Deliverability Manager.

## Unclear in the docs

- The minimum volume and evaluation period behind the bounce and complaint rates.
- **Best-practice bounce target:** the enforcement FAQ says below 2%, the reputation dashboard
  page says below 5%. The review threshold (5%) agrees on both.
- Whether a duplicate `SendEmail` with the same content within seconds is deduplicated (nothing
  documented; assume it is not).
