# Keys and personal data

What the shop keeps secret, what it knows about people, and what to do when something leaks.
How to report a weakness and how fast it is fixed: [`SECURITY.md`](../SECURITY.md).

Change this page in the PR that adds a key, a kind of personal data, or a place where either is
stored.

## Keys and passwords of the shop

- **Where they are:** in production in AWS Secrets Manager, given to the apps as environment
  variables (set up in Phase 8, #589). Locally in `.env`, which is never committed. Never in code,
  logs, issues or chat.
- **Who holds them:** the owner. Staff need none of them.
- **When they are replaced:** after a leak, or when somebody who could read them leaves. No fixed
  schedule: a routine change of a payment key can stop payments, and none of them wears out with
  use here.
- **After a change,** restart the API and the worker; they read the environment only at startup.

| Variable | What it opens | How to replace it |
|---|---|---|
| `DATABASE_URL` | Everything the shop stores; the owner's also the tables themselves | [`database-user.md`](runbooks/database-user.md) |
| `REDIS_URL` | Queues, rate limits, Checkbox's cashier token for up to 7 days | New Redis password, then the variable |
| `MONOBANK_TOKEN` | Creating and refunding monobank payments | New token at monobank; then one real payment and refund (#184) |
| `LIQPAY_PUBLIC_KEY`, `LIQPAY_PRIVATE_KEY` | The same at LiqPay, and signing its callbacks | New pair in the LiqPay cabinet; change both together |
| `CHECKBOX_LICENSE_KEY`, `CHECKBOX_CASHIER_PIN` | Issuing fiscal receipts in the shop's name | In the Checkbox cabinet; also delete `checkbox:token` in Redis |
| `NOVA_POSHTA_API_KEY` | Waybills, and the recipients' names and phones on them | New key in the business cabinet; it is also part of the address labels are printed from |
| `ORDER_TOKEN_KEY` | Together with the database: guest orders of the last 24 hours | See "Two encryption keys" |
| `SECOND_FACTOR_KEY` | Together with the database: the staff's authenticator codes | [`staff-second-factor.md`](runbooks/staff-second-factor.md) |
| `ANTHROPIC_API_KEY` | Questions to Claude at the shop's cost, up to its monthly limit | [`staff-helper.md`](runbooks/staff-helper.md) |
| `REQUESTS_GITHUB_TOKEN` | Reading and writing issues of one repository | [`staff-helper.md`](runbooks/staff-helper.md) |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The local image storage only | Local development; AWS uses the task's role instead of keys |

Emails go out through SES with the task's role, so there is no key for them.

### Two encryption keys

Each has a `..._PREVIOUS` variable, so values sealed with the old key still open during a change.
Production refuses to start with the development keys.

- **`ORDER_TOKEN_KEY`:** move the old value to `ORDER_TOKEN_KEY_PREVIOUS`, set a new one
  (`openssl rand -base64 32`), and remove the previous one a day later: sealed tokens are kept for
  24 hours. The key that counts popular searches is derived from it, so after a change a visitor's
  repeated search may be counted once more (ADR 0035), and links to review an order, sent before
  it, stop proving the purchase once the previous key is gone (ADR 0059).
- **`SECOND_FACTOR_KEY`:** the runbook has the steps and a command that says when the previous key can
  go.

### After a leak

1. **Replace the key at once,** starting with where it is issued (the bank, LiqPay, AWS), so the
   old one stops working. Deleting the message or commit it leaked in is not enough.
2. **Look for use of it:** payments and refunds in the bank's or LiqPay's cabinet, receipts in
   Checkbox, waybills at Nova Poshta, usage at Anthropic.
3. **If the database may have been read:** end all sessions, replace both encryption keys, have the
   staff set up a new second factor, and tell customers and staff to change their passwords.
4. **If personal data got out,** ask a lawyer the same day whom the shop must inform and by when.
5. Write down what happened and what was changed, in a private place, not in this repository.

## Algorithms

| For | Algorithm | Code (`apps/api/src`) |
|---|---|---|
| Passwords | Argon2id, 19 MiB, 2 passes; older hashes are renewed at the next sign-in | `users/password.ts` |
| Session, cart, order and email-link tokens | 256 random bits; only their SHA-256 is stored | `platform/secret-token.ts`, `users/session-policy.ts` |
| Values that must be readable again | AES-256-GCM, a random IV each, bound to their owner | `platform/sealed-token.ts` |
| Staff's authenticator codes | TOTP with HMAC-SHA-1, which the apps expect | `users/totp.ts` |
| Recovery codes | 140 random bits; only their SHA-256 is stored | `users/recovery-codes.ts` |
| Breached-password lookup | SHA-1, set by Have I Been Pwned; five characters of it are sent | `users/breached-passwords.ts` |
| monobank's webhooks | ECDSA with SHA-256, set by the bank | `payments/monobank/` |
| LiqPay's requests and callbacks | SHA3-256 with the private key, set by LiqPay | `payments/liqpay/` |
| Key for counting searches | HKDF with SHA-256 from `ORDER_TOKEN_KEY` | `catalog/popular-searches.service.ts` |

All of it comes from Node's OpenSSL and `@node-rs/argon2`. Only monobank's signatures and TLS
use public-key cryptography, which quantum computers could one day break; both change on the
provider's side or with Node.

## Levels

| Level | Examples | May be logged | Who may see it |
|---|---|---|---|
| **Secret** | keys above, passwords, tokens, second factor secrets and recovery codes | Never | Nobody in readable form; the owner holds the shop's own keys |
| **Personal** | name, phone, email, what somebody ordered and where it goes | No. Use the user, order or session ID; an IP address only for security events and request lines | The person, and staff whose work needs it |
| **Internal** | stock counts, revenue, the audit log | IDs and counts | Staff; revenue only with `reports:read` |
| **Public** | products, prices, photos, legal texts | Yes | Everybody |

Secret and personal data travel only over HTTPS, never in a query string of ours. The one exception
is staff searching orders or users by phone or email: accepted so that Back and shared filters work;
the API's log drops query strings and the load balancer's must too (Phase 8).

## Personal data

| Data | Level | Where | How long |
|---|---|---|---|
| Account: name, email, phone | Personal | `users` | Until deletion is asked for (an administrator's button, #597) |
| Password hash | Secret | `users` | As long as the account |
| Staff's second factor and recovery codes | Secret | users module, encrypted or hashed | Until replaced, reset, or the person stops being staff |
| Sessions, with the browser's name, without an IP address | Personal | `sessions` | Until sign-out or expiry (ADR 0012), then deleted hourly |
| Cart | Personal | `carts` | Guests: 30 days after the last change. Customers: as long as the account |
| Order: name, phone, email, items, pickup point | Personal | `orders` and its tables | As long as tax law requires; clearing old contacts waits for the accountant's answer (#597) |
| Notes on an order: the customer's and staff's (ADR 0050) | Personal | `orders`, `order_staff_notes` | With the order; a staff note's text until its author deletes it |
| Guest order token, sealed | Secret | `orders` | 24 hours sealed, then only its hash |
| Payments, refunds, receipts: amounts and the providers' numbers | Personal | payments and fiscalization modules | With the order |
| Discount code uses: phone and email | Personal | `discount_redemptions` | With the order, so that a code works once per person |
| Cash on delivery blocks: phone or account | Personal | `cod_blocks` | Until staff lift them |
| Waybills: numbers and Nova Poshta's reference to the recipient | Personal | `shipments` | With the order |
| Emails sent: kind, time, a hash of the address | Personal | `email_messages` | 90 days |
| Audit log: who changed what, colleagues' names, no customer contacts | Personal | `audit_log`, append-only | No limit |
| Events waiting to be handled: IDs | Internal | `outbox_events`, Redis queues | 7 days after they are handled |
| IP addresses and hashes of emails for rate limits | Personal | Redis | Until the limit's window ends (ADR 0014) |
| Popular searches: text and day, without a person | Internal | `search_counts` | 90 days; the visitor's code in Redis at most 30 |
| Visits and steps to an order: page, browser, approximate place, a code for the visitor that changes monthly; no IP address | Internal | Umami's own database (ADR 0047) | One year, by a job on the server (#676) |
| Request log: time, path, status, IP, IDs | Personal | standard output | Decided with the log storage in Phase 8 |
| Photos of products | Public | object storage | Hidden data such as the place is removed before upload (ADR 0015) |
| Reviews | Personal: name, email, what they bought | `product_reviews` | Only name, stars and text are shown, after staff allowed them. Refused ones are deleted after 90 days; a deleted account's keep neither name nor email (ADR 0059) |
| Photos from customers | Personal until staff allow them | a private bucket, then the public one | Drawn anew, so nothing hidden in the file is left; staff see them through the API only (ADR 0060) |

Card numbers never reach the shop: customers type them on monobank's or LiqPay's page. What the
providers report about a payment is kept without card and personal details (`payment_events`).

**Given to others:** monobank and LiqPay (payment), Checkbox (receipts), Nova Poshta (delivery),
Amazon SES (emails), Anthropic (the staff's helper: an order without the customer's name and contacts),
GitHub (requests to the developer, written and sent by a person). The privacy policy
(`apps/storefront/content/legal/`) must name everybody who receives customers' data.
