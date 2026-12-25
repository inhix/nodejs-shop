# monobank acquiring (plata by mono) API

Source: https://api.monobank.ua/docs/acquiring.html, read on 2026-12-08. The page is a Redoc
render of an OpenAPI document titled "Acquiring", version `v2410`. Quotes are verbatim Ukrainian,
followed by an English translation. Re-read on 2026-12-15 (#237): still `v2410`; the refund
section was checked against it, and the statement and merchant details sections were added.

Will be used by the monobank client and webhook (PRs 3j, 3k), the reconciliation job (3l),
refunds (4h) and the daily payout check (4m). Decisions built on this file go in ADR 0019 (#149)
and the refunds ADR (4b).

Only the endpoints the shop uses are described here. The API has more (QR terminals, card
tokens, sub-merchants, splits), which we do not use.

## Basics

- Base URL: `https://api.monobank.ua`.
- Authentication: the `X-Token` header on every request: "Токен з особистого кабінету
  https://web.monobank.ua/ або тестовий токен з https://api.monobank.ua/" (a token from the
  merchant cabinet at web.monobank.ua, or a test token from api.monobank.ua).
- Amounts are integers in minor units: "Сума оплати у мінімальних одиницях (копійки для
  гривні)" (amount in minor units, kopiykas for hryvnia). This matches our money rule; no
  conversion is needed.
- Currency is the ISO 4217 **numeric** code (`ccy`), default `980` (UAH). Our client maps
  `980` ⇄ `UAH` at its boundary (#113).
- Dates are ISO 8601 `date-time` strings (`2019-08-24T14:15:22Z` in the examples).
- `X-Cms` and `X-Cms-Version` headers are for CMS plugin authors; we do not send them.

### Errors

Every error response has the body `{ "errCode": string, "errText": string }`. About
`errText`: "має виключно інформативну функцію, використовувати його в бізнес-логіці не
варто" (it is informational only; do not use it in business logic).

| HTTP | Meaning (from the spec) |
|---|---|
| 400 | A request parameter is invalid |
| 403 | The token is invalid (`errCode` `FORBIDDEN`) |
| 404 | Not found (e.g. the invoice) |
| 405 | Wrong HTTP method |
| 429 | Too many requests |
| 500 | Unexpected error |

The docs give no rate-limit numbers.

## Test environment

From the page introduction:

> API може працювати в режимі тестового середовища. Для цього потрібно використовувати токен
> із https://api.monobank.ua/

> Для тестування не потрібно мати термінал або дозвіл для тестування эквайрингу, тестове
> середовище доступне всім клієнтам банку. В тестовому середовищі для оплати можна
> використовувати будь-які номер, дату та cvv картки, навіть якщо вони не є дійсними. Єдина
> умова: номер картки повинен бути валідним за алгоритмом Луна.

In English:
- Using a test token from api.monobank.ua puts the API in test mode.
- Any monobank customer can use it; no terminal or approval is needed.
- Any card number, expiry and CVV are accepted, as long as the number passes the Luhn check.
- A real card is accepted but not charged.

## Create an invoice

`POST /api/merchant/invoice/create`

Request body (fields we use):

| Field | Type | Notes |
|---|---|---|
| `amount` | int64, required | Minor units |
| `ccy` | int32 | ISO 4217 numeric, default `980` |
| `merchantPaymInfo.reference` | string | "Номер чека, замовлення, тощо; визначається мерчантом" (set by the merchant). We send our payment ID |
| `merchantPaymInfo.destination` | string, max 280 | Payment purpose shown to the customer |
| `merchantPaymInfo.comment` | string, max 280 | Internal note |
| `merchantPaymInfo.basketOrder[]` | array | Cart lines: `name`, `qty`, `sum` (unit price, minor units), `total`, `code`, optional `icon`, `unit`. Required only "при активній звʼязці з ПРРО" (when monobank's own fiscal link is enabled) |
| `redirectUrl` | string | Where the customer returns after paying, success or failure (GET) |
| `webHookUrl` | string | Where status changes are POSTed (see Webhook) |
| `validity` | int64, seconds | "за замовчуванням рахунок перестає бути дійсним через 24 години" (default 24 hours) |
| `paymentType` | `debit` \| `hold` | We use `debit` (#149 decision 7). A hold lasts 9 days and is cancelled if not finalized |

Not used: `qrId`, `code` (sub-merchants), `saveCardData` (tokenization, off by default),
`agentFeePercent`, `tipsEmployeeId`, `merchantPaymInfo.customerEmails` and `discounts`. Those
two fields feed monobank's own link to Checkbox; we issue our own receipts (Phase 4).

Response `200`:

| Field | Notes |
|---|---|
| `invoiceId` | string, "унікальний" (unique), e.g. `p2_9ZgpZVsl3`. Stored as `payments.provider_ref` |
| `pageUrl` | Payment page for the customer, e.g. `https://pay.mbnk.biz/p2_9ZgpZVsl3` |

## Invoice status

`GET /api/merchant/invoice/status?invoiceId={invoiceId}`

Described as: "Метод перевірки статусу рахунку при розсинхронізації з боку продавця або
відсутності webHookUrl при створенні рахунку" (for checking an invoice when the merchant is
out of sync, or when no webHookUrl was given). The reconciliation job uses it.

Response fields (the webhook body has the same shape):

| Field | Type | Notes |
|---|---|---|
| `invoiceId` | string, required | |
| `status` | enum, required | See the table below |
| `failureReason` | string | e.g. "Неправильний CVV код" |
| `errCode` | string | Payment error code, e.g. `59`; the table "Помилки в процесі оплати" on the page lists about 40 codes and whom the customer should contact |
| `amount` | int64, required | Minor units |
| `ccy` | int32, required | |
| `finalAmount` | int64 | "змінюється після оплати та повернень" (changes after payment and refunds) |
| `createdDate` | date-time | |
| `modifiedDate` | date-time | Last change; used for the stale-update check |
| `reference` | string | Our `merchantPaymInfo.reference` |
| `destination` | string | |
| `cancelList[]` | array | Refund requests: `status` (`processing` \| `success` \| `failure`), `amount`, `ccy`, `createdDate`, `modifiedDate`, `approvalCode`, `rrn`, `extRef` |
| `paymentInfo` | object | `maskedPan`, `approvalCode`, `rrn`, `tranId`, `terminal`, `bank`, `paymentSystem` (`visa` \| `mastercard`), `paymentMethod` (`pan` \| `apple` \| `google` \| `monobank` \| `wallet` \| `direct`), `fee`, `country`, `agentFee` |
| `walletData`, `tipsInfo` | object | Not used |

`paymentInfo.maskedPan` is a masked card number. Per CLAUDE.md we do not log it, and we drop it
before storing `payment_events.payload`.

### Statuses

| `status` | Meaning (translated) |
|---|---|
| `created` | Invoice created, waiting for payment |
| `processing` | Payment is being processed |
| `hold` | Amount is held (only with `paymentType: hold`) |
| `success` | Paid |
| `failure` | Payment failed |
| `reversed` | "оплата повернена після успіху" (returned after success) |
| `expired` | Validity ran out |

## Webhook

From the `webHookUrl` description:

> на цю адресу буде надіслано дані про стан платежу при зміні статусу, окрім статусу
> `expired`. Зміст тіла запиту ідентичний відповіді запиту "Статус рахунку".

> Гарантії доставки повідомлень одне за одним не надається. Тобто, може бути ситуація, коли
> вебхук про успішну оплату (`status=success`) прийде раніше за вебхук про обробку цієї оплати
> (`status=processing`). Краще орієнтуватись на поле `modifiedDate` при аналізі поточного
> статусу рахунку. Вебхук із більшим `modifiedDate` буде актуальним.

From the page introduction:

> На кожну зміну статусу рахунку бекенд еквайрингу виконає до 3-х спроб POST запиту, поки у
> відповідь не отримує http-статус 200 OK. З параметром X-Sign у хідерах.

What this means for us:
- **No webhook for `expired`.** Only the status endpoint shows that an invoice expired, so the
  reconciliation job (3l) must poll it.
- **Webhooks can arrive out of order.** The one with the larger `modifiedDate` wins. This is
  our stale-update rule: compare with `payments.provider_modified_at`.
- **At most 3 delivery attempts**, until a `200 OK`. The interval between attempts is not given.
  A webhook lost after 3 attempts is caught by reconciliation.
- The body is the same JSON as the status response. It carries **no event ID**, so ADR 0019
  defines the `dedup_key` (for example `invoiceId` + `status` + `modifiedDate`).
- The handler must answer `200` quickly and do no external calls (CLAUDE.md).

### Signature (`X-Sign`)

`X-Sign` is a base64 ECDSA signature of the request body: "Параметр містить підпис тіла запиту
вебхуку по стандарту ECDSA."

How to verify, from the page's Go, Python, PHP and NodeJs examples:

1. Decode the public key from base64. The result is a PEM `PUBLIC KEY` (X.509
   SubjectPublicKeyInfo): "base64-закодований x.509 ecdsa відкритий ключ".
2. Decode `X-Sign` from base64. The result is an ASN.1 (DER) ECDSA signature
   (`ecdsa.VerifyASN1` in the Go example).
3. Verify it over the SHA-256 of the **raw body bytes** exactly as received. Do not verify a
   re-serialized JSON object.

The NodeJs example, verbatim:

```javascript
let signatureBuf = Buffer.from(xSignBase64, 'base64');
let publicKeyBuf = Buffer.from(pubKeyBase64, 'base64');

let verify = crypto.createVerify('SHA256');

verify.write(message);
verify.end();

let result = verify.verify(publicKeyBuf, signatureBuf);
```

The page includes a complete test vector (example key, `X-Sign` value and body) that our unit
test can reuse:

- public key (base64): `LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUZrd0V3WUhLb1pJemowQ0FRWUlLb1pJemowREFRY0RRZ0FFQUc1LzZ3NnZubGJZb0ZmRHlYWE4vS29CbVVjTgo3NWJSUWg4MFBhaEdldnJoanFCQnI3OXNSS0JSbnpHODFUZVQ5OEFOakU1c0R3RmZ5Znhub0ZJcmZBPT0KLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==`
- `X-Sign`: `MEUCIQC/mVKhi8FKoayul2Mim3E2oaIOCNJk5dEXxTqbkeJSOQIgOM0hsW0qcP2H8iXy1aQYpmY0SJWEaWur7nQXlKDCFxA=`
- body: the JSON below, exactly: 2-space indentation, `\n` line endings, no trailing newline
  (582 bytes).

Checked on 2026-12-08 with Node's `crypto.createVerify('SHA256')`: the signature verifies over
this body. **Copied from the page as displayed, it does not verify.** The page's Markdown adds
two more spaces to every line, and a single changed byte breaks the signature, which is why we
verify raw bytes.

```json
{
  "invoiceId": "p2_9ZgpZVsl3",
  "status": "created",
  "failureReason": "string",
  "amount": 4200,
  "ccy": 980,
  "finalAmount": 4200,
  "createdDate": "2019-08-24T14:15:22Z",
  "modifiedDate": "2019-08-24T14:15:22Z",
  "reference": "84d0070ee4e44667b31371d8f8813947",
  "cancelList": [
    {
      "status": "processing",
      "amount": 4200,
      "ccy": 980,
      "createdDate": "2019-08-24T14:15:22Z",
      "modifiedDate": "2019-08-24T14:15:22Z",
      "approvalCode": "662476",
      "rrn": "060189181768",
      "extRef": "635ace02599849e981b2cd7a65f417fe"
    }
  ]
}
```

### Public key

`GET /api/merchant/pubkey` returns `{ "key": "<base64 PEM>" }`.

> Ключ можна кешувати і робити запит на отримання нового, коли верифікація підпису з поточним
> ключем перестане працювати. Кожного разу робити запит на отримання ключа не треба.

(The key can be cached; fetch a new one when verification with the current key stops working.
Do not fetch it every time.)

## Invalidate an unpaid invoice

`POST /api/merchant/invoice/remove` with `{ "invoiceId": string }`.

"Інвалідація рахунку, якщо за ним ще не було здіснено оплати" (invalidates an invoice that has
not been paid yet). The response is `200` with an empty body.

This is how a new payment attempt can retire the previous invoice (#149 decision 8). It is also
what to call when an order is cancelled while its invoice is still open.

## Refund (cancel a successful payment)

`POST /api/merchant/invoice/cancel`: "Скасування успішної оплати рахунку" (cancels a successful
payment).

| Field | Type | Notes |
|---|---|---|
| `invoiceId` | string, required | |
| `extRef` | string | Our reference for this refund. We send the `refunds.id` |
| `amount` | int64 | Only "при частковому поверненні" (for a partial refund). We do full refunds only and omit it |
| `items[]` | array | Lines for a return receipt, required only when monobank's fiscal link is enabled |

Response `200`: `status` (`processing` \| `success` \| `failure`), `createdDate`,
`modifiedDate`. The outcome then shows in `cancelList` on the invoice, and the invoice moves to
`reversed` when the payment is fully returned.

A refund made in the cabinet shows the same way, so `invoice/status` finds one whose webhook was
lost (#472 T8). What `finalAmount` holds after a full refund is not documented; the shop only takes
a `reversed` with an amount between zero and the payment for a partial refund.

## Statement (daily payout check)

`GET /api/merchant/statement`: "Виписка за період" (statement for a period).

| Query | Type | Notes |
|---|---|---|
| `from` | int64, required | "utc unix timestamp" (seconds) |
| `to` | int64 | Same format |
| `code` | string | Sub-merchant terminal; we have none |

Response `200`: `{ "list": [...] }`, "Виписка, впорядкована від більшої дати до меншої" (the
statement, newest first). Each item:

| Field | Notes |
|---|---|
| `invoiceId` | The invoice: our `payments.provider_ref` |
| `reference` | "Номер чека, замовлення, тощо, який було вказано мерчантом при створенні рахунку" (the reference we gave when creating the invoice): our payment ID |
| `status` | `hold` \| `processing` \| `success` \| `failure` |
| `amount` | Kopiykas |
| `profitAmount` | "Сума, яку отримає мерчант на свій рахунок після взаєморозрахунку з банком" (what the merchant receives after settlement with the bank), i.e. after the fee |
| `ccy` | `980` |
| `date` | "Дата і час фін. операції у форматі RFC-3339" (time of the financial operation) |
| `paymentScheme` | `full` for us (`bnpl_*` are pay-later schemes) |
| `cancelList` | "Перелік операцій скасування" (refunds of this payment) |
| `maskedPan`, `approvalCode`, `rrn` | Card data; not stored |

This lists payments, not bank transfers to our account: the check compares `success` items
(minus `cancelList`) with the orders we marked paid, which catches money that never arrived and
payments we never recorded.

## Merchant details

`GET /api/merchant/details`: "Дані мерчанта". Response `200`: `merchantId`, `merchantName`,
`edrpou` ("Код ЄДРПОУ", the company code). Comparing `edrpou` (or `merchantId`) with a value in
configuration at startup is one way to notice a test token in production (Phase 3 review S1);
what the test token returns here is not documented (see "Unclear").

## Not used

- `POST /api/merchant/invoice/finalize`: finalizes a hold. We use `debit`.
- Card tokens, wallets, QR terminals, sub-merchants, employees, receipts and fiscal checks
  (monobank's own fiscalization: we issue receipts through Checkbox, `docs/vendor/checkbox`).

## Unclear in the docs

To be checked against the test environment in the PR that uses each part (3j, 3k, 3l):

- Whether the test environment sends webhooks, and from which key the test `X-Sign` comes
  (`/pubkey` called with the test token).
- The interval between the 3 webhook attempts, and whether a non-`200` reply or a timeout
  counts as a failed attempt.
- What `remove` answers for an invoice that is `processing` or already paid.
- The smallest allowed `validity`.

Added 2026-12-15, for 4h and 4m:

- The longest period one `statement` call accepts, its rate limit, and whether it pages.
- Whether `statement` includes refunded payments with `status: success` and a `cancelList`, or a
  separate status.
- What `details` returns for a test token (if it differs from the real merchant, it can detect a
  test token in production).
- Rate limits: only `429` is documented, with no numbers.
