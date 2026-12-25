# LiqPay API: checkout, callback, status, refund

Sources, all read on 2026-12-08 (Ukrainian pages; quotes are verbatim, followed by an English
translation):

- Checkout: https://www.liqpay.ua/doc/api/internet_acquiring/checkout
- Callback: https://www.liqpay.ua/doc/api/callback
- Payment status: https://www.liqpay.ua/uk/doc/api/information/status_payment
- Refund: https://www.liqpay.ua/uk/doc/api/internet_acquiring/refund
- Testing: https://www.liqpay.ua/uk/doc/api/testing
- Errors: https://www.liqpay.ua/uk/doc/api/errors

Added on 2026-12-15 (#237), when the refund page was also re-read and still matched:

- Payment archive: https://www.liqpay.ua/uk/doc/api/information/payment_archive
- Register: https://www.liqpay.ua/uk/doc/api/information/register

The pages show no publication date. The current API version is `7`.

Will be used by the LiqPay adapter (PR 3m), refunds (4h) and the daily payout check (4m).
Decisions built on this file go in ADR 0019 (#149) and the refunds ADR (4b). We write our own
client; LiqPay's SDKs are not used (CLAUDE.md).

## Request format

Every call, server-to-server or a browser redirect, sends two form fields, `data` and
`signature`, by POST:

> data — json рядок з параметрами APIs закодована функцією base64, base64_encode( json_string ),
> signature — унікальний підпис кожного запиту base64_encode( sha3-256( private_key + data + private_key) )

| Model | URL |
|---|---|
| Server-to-server (status, refund) | `https://www.liqpay.ua/api/request` |
| Client-to-server (customer's browser opens the payment page) | `https://www.liqpay.ua/api/3/checkout` |

### Signature

`signature = base64( sha3-256( private_key + data + private_key ) )`, where `data` is the base64
string itself, not the decoded JSON. The SHA3-256 digest is binary (32 bytes) before base64.

**The pages contradict themselves.** The text and the version 7 example use SHA3-256. The SDK
code samples on the same pages (shell, PHP, Go, with `"version": 3`) still use SHA-1. We checked
the version 7 example on 2026-12-08 with Node:
`createHash('sha3-256').update(private_key + data + private_key).digest('base64')` gives exactly
the published `0adgJ8F2Ds5HCVkcz4AlmdLMRoIJf7IxsL3QmeFRz/s=`. SHA-1 gives a different value. We
use SHA3-256.

Test vector from the checkout page (verified as above):

| | Value |
|---|---|
| `private_key` | `a4825234f4bae72a0be04eafe9e8e2bada209255` |
| JSON | `{"public_key":"i00000000","version":7,"action":"pay","amount":"3","currency":"UAH","description":"test","order_id":"000001"}` |
| `data` | `eyJwdWJsaWNfa2V5IjoiaTAwMDAwMDAwIiwidmVyc2lvbiI6NywiYWN0aW9uIjoicGF5IiwiYW1vdW50IjoiMyIsImN1cnJlbmN5IjoiVUFIIiwiZGVzY3JpcHRpb24iOiJ0ZXN0Iiwib3JkZXJfaWQiOiIwMDAwMDEifQ==` |
| `signature` | `0adgJ8F2Ds5HCVkcz4AlmdLMRoIJf7IxsL3QmeFRz/s=` |

The `private_key` must never reach the browser or the logs. Only `data` and `signature` do.

### Amounts

**LiqPay amounts are decimal hryvnias, not kopiykas:** "Сума платежу. Наприклад: 5, 7.34". Our
client converts at its boundary:
- outgoing: integer kopiykas → a decimal string, e.g. `734` → `"7.34"`;
- incoming: parse the decimal text to kopiykas exactly. Never compute `amount * 100` in
  floating point: `4.35 * 100` is `434.99999999999994` (`7.34 * 100` happens to be exact).

Currency is a string code: `UAH`, `USD` or `EUR`.

## Checkout (create a payment)

The customer's browser POSTs `data` and `signature` to `https://www.liqpay.ua/api/3/checkout`,
"де відкриється платіжна сторінка LiqPay" (which opens the LiqPay payment page).

`data` JSON (fields we use):

| Field | Required | Notes |
|---|---|---|
| `version` | yes | `7` |
| `public_key` | yes | Shop identifier |
| `action` | yes | `pay` (direct charge). Others: `hold`, `subscribe`, `paydonate`, `auth` |
| `amount` | yes | Decimal hryvnias |
| `currency` | yes | `UAH` |
| `description` | yes | Payment purpose |
| `order_id` | yes | "Унікальний ID покупки у Вашому магазині. Максимальна довжина 255 символів" (unique purchase ID in the shop, max 255 characters). See below |
| `expired_date` | no | "Час до якого клієнт може оплатити рахунок за UTC" (deadline for paying, UTC), format `2016-04-24 00:00:00` |
| `language` | no | `uk` or `en` |
| `result_url` | no | Where the customer returns afterwards, max 510 characters |
| `server_url` | no | Our callback URL (server to server), max 510 characters |
| `paytypes` | no | Payment methods offered: `apay`, `gpay`, `card`, `privat24`, `moment_part`, `paypart`, `cash`, `invoice`, `qr`. Shop settings apply if omitted |

Not used: `rro_info` (LiqPay's own fiscalization; we use Checkbox), `split_rules`, sender
fields, subscriptions, `customer` / `recurringbytoken` (one-click and card tokens), `dae`,
product fields.

**`order_id` is our payment ID, not the order ID.** Status and refund look a payment up by
`order_id` alone, and one order can have several payment attempts (#149 decision 8). So each
attempt needs its own unique `order_id`.

## Callback (server_url)

> Після обробки операції процесінгом LiqPay і отриманням кінцевого статусу, на ваш сервер буде
> відправлений POST запит з двома параметрами data і signature

(After LiqPay processes the operation and it reaches a final status, a POST with the two
parameters `data` and `signature` is sent to your server.)

To verify it: compute `base64(sha3-256(private_key + data + private_key))` from the received
`data` and compare it with the received `signature`. Only when they match:

> значить ви отримали справжню відповідь від сервера LiqPay … і можна виконувати зобов'язання
> перед клієнтом по платежу

(the response really comes from LiqPay, and you can fulfil the order.) Our comparison is
constant-time (CLAUDE.md). The callback examples on this page also show SHA-1; see Signature.

`data` decodes to JSON. Fields we use:

| Field | Type | Notes |
|---|---|---|
| `order_id` | string | Our payment ID |
| `payment_id` | number | LiqPay's payment ID. Kept in `payment_events`; `payments.provider_ref` holds our `order_id` instead (#177, decision 1) |
| `liqpay_order_id` | string | LiqPay's own order ID |
| `status` | string | See Statuses |
| `action` | string | `pay`, `hold`, `subscribe`, `regular` |
| `amount`, `currency` | number, string | Decimal hryvnias; checked against our payment |
| `create_date`, `end_date` | string | "Дата створення платежу"; `end_date` is "Дата завершення/зміни платежу" (date the payment finished or changed). Candidate for the stale-update check |
| `err_code`, `err_description` | string | On failure |
| `public_key` | string | Must equal ours |
| `version` | number | `7` |
| `refund_date_last` | string | Date of the last refund |
| `refund_amount` | not checked | "Сума повернення" (refund amount), read 2026-12-25 (#472). On the callback page only; the status page does not list it |

The payload also holds personal and card data: `ip`, `sender_phone`, `sender_first_name`,
`sender_last_name`, `sender_card_mask2`, `sender_iban`, `card_token`. These are removed before
`payment_events.payload` is stored, and never logged (CLAUDE.md).

## Statuses

From the callback page (the status API returns the same list):

| Group | `status` | Meaning (translated) |
|---|---|---|
| Final | `success` | Paid |
| Final | `failure` | Payment failed |
| Final | `error` | Failed: data filled in incorrectly |
| Not in the docs' list | `try_again` | Seen in the sandbox (2026-12-12, #149) for a declined test card (`err_code: limit`, `err_description: "Limit is exceeded"`): the payment failed and the customer may try again on the same page. No callback was sent for it; only a status request showed it |
| Final | `reversed` | Payment returned |
| Final | `subscribed`, `unsubscribed` | Subscriptions (not used) |
| Needs the customer | `3ds_verify`, `captcha_verify`, `cvv_verify`, `ivr_verify`, `otp_verify`, `password_verify`, `phone_verify`, `pin_verify`, `senderapp_verify`, `wait_qr`, `wait_sender` | Payment waits for a confirmation step |
| Other | `processing` | Being processed |
| Other | `prepared` | Created, waiting for the customer |
| Other | `invoice_wait` | Invoice created, waiting for payment |
| Other | `cash_wait` | Waiting for cash at a terminal |
| Other | `hold_wait` | Amount held |
| Other | `wait_accept` | "Кошти з клієнта списані, але магазин ще не пройшов перевірку. Якщо магазин не пройде активацію протягом 60 днів, платежі будуть автоматично скасовані" (money taken, but the shop is not yet verified; payments are cancelled automatically if it is not activated within 60 days) |
| Other | `wait_compensation` | "Платіж успішний, буде зарахований в щодобовій проводці" (successful; credited in the daily settlement) |
| Other | `wait_secure` | Under review |
| Other | `wait_card`, `wait_lc`, `wait_reserve` | Payout card missing, letter of credit, reserved for a refund |

ADR 0019 decides how each status maps to ours (`created | processing | succeeded | failed |
expired`). `wait_compensation` and `wait_accept` need a decision: the customer has paid, but the
money has not reached the shop yet.

## Payment status (reconciliation)

POST `data` + `signature` to `https://www.liqpay.ua/api/request` with:

| Field | Required | Value |
|---|---|---|
| `version` | yes | `7` |
| `public_key` | yes | |
| `action` | yes | `status` |
| `order_id` | yes | Our payment ID |

The response has the callback fields plus `result` (`ok` or `error`). "Якщо статус не
остаточний, через якийсь час ви можете повторно викликати дане API" (if the status is not
final, call again later).

## Refund

POST `data` + `signature` to `https://www.liqpay.ua/api/request` with:

| Field | Required | Value |
|---|---|---|
| `version` | yes | `7` |
| `public_key` | yes | |
| `action` | yes | `refund` |
| `amount` | yes | Decimal hryvnias. "може бути повним або частковим" (full or partial); we send the full amount |
| `order_id` | yes | Our payment ID |

Response: `result` (`ok` \| `error`), `payment_id`, `status` (e.g. `reversed`), `wait_amount`.

`wait_amount` tells where the money comes from:
- `true`: "повернення за рахунок майбутніх платежів" (paid out of future incoming payments);
- `false`: "з рахунку мерчанта" (paid from the merchant's account).

Paying from the account is available only if the account is at PrivatBank, by agreement. With
future payments, "повернення на картку клієнта буде виконано як тільки сума нових платежів …
буде дорівнювати сумі повернення" (the customer is refunded once new incoming payments cover the
amount). After the refund, "LiqPay повертає статус на server-url компанії" (LiqPay sends the
status to our callback URL).

The pages do not say which status a **partial** refund leaves on the payment (read again
2026-12-25, #472). The shop takes a `reversed` with a `refund_amount` other than the payment's
amount for a partial refund, and one without `refund_amount` for a full one. A paid payment with a
`refund_amount` below its amount counts as partly refunded too (T13).

## Payment archive (daily payout check)

"Отримання архіву всіх прийнятих платежів компанії. Архів містить успішні і неуспішні оплати,
блокування, повернення" (the archive of all the company's payments: successful and failed
payments, holds, refunds). "Отримання архіву платежів за період 1 міс." (one call covers up to
one month.)

POST `data` + `signature` to `https://www.liqpay.ua/api/request` with:

| Field | Required | Value |
|---|---|---|
| `version` | yes | `7` ("Поточне значення - 7") |
| `public_key` | yes | |
| `action` | yes | `reports` |
| `resp_format` | no | `json` (default), `csv`, `xml` |
| `date_from`, `date_to` | no | "в форматі timestamp в мілісекундах" (milliseconds since the epoch) |

Response fields we read: `order_id` (our payment ID), `payment_id`, `status` (`success`,
`failure`, `error`, `reversed`, ...), `amount`, `currency`, `receiver_commission`,
`create_date`, `end_date`. The archive also carries the payer's name, phone, card mask and IP
address (`sender_first_name`, `sender_phone`, `sender_card_mask2`, `ip`, ...): personal data the
check must not store or log.

The page's shell example sends `version: 3` and signs with SHA-1, unlike the table and the rest
of the API (version 7, SHA3-256, which the sandbox requires for other actions). We use version 7
and SHA3-256, and check `reports` in the sandbox.

**Checked on the sandbox** (2026-12-19, #297, one read-only call with the owner's go-ahead):
version 7 with SHA3-256 works. The answer is `{ "result": "success", "data": [ ... ] }` (note
`success`, where other actions answer `ok`); sandbox payments are included. `amount` is a number in
hryvnias, `create_date` and `end_date` are numbers in milliseconds, `order_id` is a string. Each
payment also carries `sender_first_name`, `sender_last_name`, `sender_card_mask2`,
`sender_card_bank`, `ip` and more, which the payout check never reads. A refunded payment's status
is `reversed`.

**Register** (`action: reports_compensation` and related) holds only financial transactions and
the payout total, but "Реєстр можуть використовувати компанії, для яких активована опція
повернення безпосередньо з рахунку компанії" (only companies with refunds directly from their
account can use it). Not used unless that option is enabled for the shop.

## Errors

A failed request returns, for example:

```json
{ "status": "error", "err_code": "err_auth", "err_description": "Необхідно увійти" }
```

The errors page lists the codes: anti-fraud (`limit`, `frod`, `decline`), non-financial
(`invalid_signature`, `order_id_empty`, `shop_blocked`, `shop_not_active` and others), and
financial ones. We branch on `status` and `err_code`, never on `err_description`.

## Sandbox

> Для кожного торговця LiqPay створює дві пари ключів - тестова пара і бойова пара. Тестові
> ключі public_key та private_key завжди починаються з приставки sandbox_ та призначені
> виключно для тестування. Реальне списання та зарахування коштів при їх використанні НЕ
> проводиться!

Every merchant gets a test pair and a live pair of keys. Test keys start with `sandbox_` and
never move real money. Keys come from creating a company in the LiqPay cabinet.

Test cards (CVV: any 3 digits; expiry: any future `mm/yy`):

| Card | Result |
|---|---|
| `4242424242424242` | Success |
| `4000000000003063` | Success with 3DS |
| `4000000000003089` | Success with OTP |
| `4000000000003055` | Success with CVV |
| `4000000000000002` | Failure, error code `limit` |
| `4000000000009995` | Failure, error code `9859` |

## Checked against the sandbox (2026-12-10, #177)

- **Status of an `order_id` LiqPay does not know** (a checkout never opened): HTTP 200,
  `{"result":"error","status":"error","err_code":"payment_not_found"}`. Reconciliation reads
  this as "nothing to report yet", or as expired once our `expires_at` has passed.
- **SHA-1 is refused on version 7:** a status request signed with SHA-1 answers
  `invalid_signature`; the same request signed with SHA3-256 is accepted.
- **The checkout form is accepted:** posting our signed `data` (amount `"7.34"`, `expired_date`
  as `YYYY-MM-DD HH:mm:ss` UTC, `language`, `result_url`, `server_url`) to `/api/3/checkout`
  answers 302 to a checkout session page.

## Checked against the sandbox (2026-12-12, #149)

A full run through a public tunnel: one paid order, one declined, one page left unpaid.

- **Callbacks** came as `POST` with `content-type: application/x-www-form-urlencoded`, exactly
  `data` and `signature`, signed with **SHA3-256** (our verifier accepts nothing else).
- **Dates** are milliseconds since the epoch, as numbers (`create_date: 1797081263001`,
  `end_date: 1797081263740`); `end_date` is later than `create_date`.
- **A success** sent one callback (`status: success`, `paytype: card`, `amount: 1250` as a
  number).
- **A decline** (`4000000000000002`) sent **no callback**. A status request answered a normal
  payment (not `result: "error"`) with `status: try_again`, `err_code: limit`.
- **A page opened and left unpaid** answered `payment_not_found` until its `expired_date`.
- **Without `paytypes`** the page offered card, Apple Pay, Google Pay and Privat24 (the shop's
  cabinet settings). We now send `paytypes: card,apay,gpay,privat24`; check the page offers only those in
  the next run.

## Unclear in the docs

Still to be checked with a completed sandbox payment and a real callback (before LiqPay is
enabled in production):

- ~~SHA-1 or SHA3-256 on callbacks~~: SHA3-256 (sandbox, 2026-12-12).
- Whether callbacks are sent for intermediate statuses (`processing`, `*_verify`). Not for
  `try_again` (sandbox, 2026-12-12).
- **No event ID in the callback.** ADR 0019 defines the `dedup_key` (for example `payment_id` +
  `status` + `end_date`).
- ~~The format of `create_date` and `end_date`~~: milliseconds since the epoch (sandbox,
  2026-12-12). Whether `end_date` grows with each change of one payment is still unseen.
- ~~The callback's content type~~: `application/x-www-form-urlencoded` (sandbox, 2026-12-12).
- How the callback is retried if we do not answer `200`.
- How to cancel an unpaid checkout. None of the pages read show one; `expired_date` limits how
  long it can be paid.
- What happens to an `order_id` reused after a failed attempt. We avoid this by using a new
  payment ID per attempt.

Added 2026-12-15, for 4h and 4m:

- Whether `reports` accepts version 7 with SHA3-256 (the page's example uses version 3 and
  SHA-1), whether the sandbox returns sandbox payments, and the response shape (array or object).
- Whether `reports` pages long periods, and its rate limit.

Added 2026-12-25 (#472 T6), for refunds with `wait_amount: true`:

- When the callback is sent: with the refund's answer, or once the customer has the money. The shop
  takes the second reading.
- Whether a callback or a status answer repeats `wait_amount`. If one says `true`, the shop goes on
  waiting.
