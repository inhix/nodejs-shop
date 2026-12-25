# Checkbox API (software cash register, ПРРО)

Sources, all read on 2026-12-15. Quotes are verbatim Ukrainian, followed by an English
translation:

- OpenAPI document: https://api.checkbox.ua/api/openapi.json, titled "checkbox API", version
  `2.113.1+48559fe2` (rendered at https://api.checkbox.ua/api/redoc). Field names, types and
  enums below come from it.
- Wiki, the prose guide the OpenAPI document links to:
  - Specification (workflow, hosts, headers, error codes): https://wiki.checkbox.ua/uk/api/specification
  - Sign-in: https://wiki.checkbox.ua/uk/api/auth
  - Shifts: https://wiki.checkbox.ua/uk/api/shifts
  - Receipts: https://wiki.checkbox.ua/uk/api/receipts
  - Cash register mode: https://wiki.checkbox.ua/uk/api/cash-register
  - Webhooks: https://wiki.checkbox.ua/uk/api/webhook
  - Test mode: https://wiki.checkbox.ua/uk/portal/test-data

Will be used by fiscalization (PR 4i, #236): a sale receipt for every card payment and a return
receipt for every refund (CLAUDE.md). Decisions built on this file go in the fiscalization ADR
(4b). We write our own client; Checkbox's SDKs are not used.

Checkbox is a ПРРО (програмний реєстратор розрахункових операцій, software cash register): it
signs each receipt with the cashier's key and delivers it to the tax service (ДПС). Only the
parts the shop uses are described here.

## Basics

- One host for test and real work: "Хост: https://api.checkbox.ua - єдина адреса (для
  тестування та фіскальної роботи)" (one address for testing and fiscal work). Test or real is
  decided by the cashier and cash register credentials, not by the URL.
- JSON in UTF-8, no envelope: a `GET` by ID returns the object "без додаткового оберту" (without
  an extra wrapper); a missing object is `404`.
- Amounts are integers in kopiykas (`price`, `value`, `sum`, `total_sum` are `integer` in the
  OpenAPI document; the wiki's examples use `10000` for 100 UAH). No conversion is needed.
- **Quantities are in thousandths:** "quantity - кількість у тисячах. 1 шт = 1000" (quantity in
  thousandths, 1 unit = 1000). One item is `quantity: 1000`.
- Timestamps are ISO 8601 with microseconds and offset, e.g. `YYYY-MM-DDThh:mm:ss.ssssss±hh:mm`.

### Headers

| Header | When | Notes |
|---|---|---|
| `X-Client-Name` | every request | "назва інтеграції (обов'язкове для заповнення)" (integration name, required) |
| `X-Client-Version` | every request | "версія інтеграції (обов'язкове для заповнення)" (integration version, required) |
| `Authorization: Bearer <token>` | after sign-in | The cashier's token |
| `X-License-Key` | shift, register and webhook calls | "ключ ліцензії каси" (the cash register's license key) |
| `X-Access-Key`, `X-Device-ID` | never | "не використовується зараз" / "не використовується для API інтеграцій" (not used now / not used for API integrations) |

### Errors

Errors are `{ "message": string }` (`HTTPError`), `{ "code": string, "message": string }`
(`CodedHTTPError`, "Код помилки у форматі `<категорія>.<код>`", error code as
`<category>.<code>`), or `422` with `detail[]` for validation. Codes the client must handle:

| Code | HTTP | Meaning |
|---|---|---|
| `receipt.already_exists` | 400 | "Помилка при створенні чека, якщо переданий в запиті ID вже існує" (the receipt ID in the request already exists): our idempotency signal, see below |
| `base.rate_limit` | 429 | Too many requests |
| `cashier.invalid_token` | 401 | Token no longer valid: sign in again |
| `cash_register.invalid_license_key` | 401 | Wrong license key: configuration error |
| `cash_register.is_not_ready` | 400 | "каса має незакриті зміни, неопрацьовані транзакції тощо" (the register has unclosed shifts, unprocessed transactions, etc.) |
| `cash_register.receipts_limit` | 403 | "лише для тестових кас … (за замовчуванням - 100 на місяць)" (test registers only, 100 receipts a month by default) |
| `cashier.test_data` | 403 | A real cashier used with a test register or the other way round |
| `online.need_to_go_offline` | 409 | The register needs offline mode for this action |
| `receipt.goods_to_return` | 400 | More units returned than were sold |
| `receipt.goods_already_returned` | 400 | "Товари чека вже були повністю повернені" (the receipt's goods were already fully returned) |
| `receipt.related_not_found` | 400 | `related_receipt_id` does not exist |
| `receipt.payment_sum_too_small` | 400 | Payments are less than the receipt total |
| `receipt.fiscal_date_before_shift_opened` | 400 | Offline `fiscal_date` earlier than the shift opening |

`GET /api/v1/receipts/{id}` also answers `429` "Вказаний чек створюється, повторіть запит
пізніше" (the receipt is being created, retry later).

## Workflow

The wiki's order of work ("Послідовність роботи"), shortened to what the shop does:

1. Sign in (get a token).
2. Check whether the register is online or offline.
3. Open a shift and poll it until `OPENED`.
4. Create receipts and poll each until `DONE`.
5. Close the shift (Z-report) and poll until `CLOSED`.
6. Rotate the token: "рекомендуємо раз на тиждень змінювати токен" (we recommend changing the
   token once a week).

The register must not be driven from two places: "Якщо ви відкриваєте касову зміну по API або
через портал - заборонено виконання інших дій через Checkbox.Kasa або Manager" (if you open the
shift via the API or the portal, other actions through Checkbox.Kasa or Manager are forbidden).
The shop's register is used by the API only.

## Sign-in

Two ways, per the sign-in page: "за допомогою ключа ліцензії каси та пінкоду касира
(рекомендований)" (license key + cashier PIN, recommended) or "за допомогою логіна та пароля
касира" (cashier login and password).

| Endpoint | Body | Extra header |
|---|---|---|
| `POST /api/v1/cashier/signinPinCode` | `{ "pin_code": string }` | `X-License-Key` |
| `POST /api/v1/cashier/signin` | `{ "login": string, "password": string }` | none |

Response `200`: `{ "access_token": string, "token_type": "bearer" }`. A wrong login is `403`
`cashier.invalid_credentials`. For a test cashier, "пароль - це його логін" (the password is its
login).

Token lifetime: "Сам токен доступу - не має чіткого строку життя" (the token has no fixed
lifetime). `POST /api/v1/cashier/signout` revokes the token it is called with.

## Shifts

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/shifts` (`X-License-Key`) | Open a shift. Body optional: `{ "id": uuid }` (our shift ID) |
| `GET /api/v1/shifts/{shift_id}` | Poll a shift |
| `GET /api/v1/cashier/shift` | The cashier's current shift (named in the endpoint description) |
| `POST /api/v1/shifts/close` | Close the current shift and create the Z-report. Body optional |

Opening and closing are asynchronous. Opening returns `202` with status `CREATED`: "Для
переведення зміни в статус OPENED необхідно щоб транзакція була підписана за допомогою КЕП та
доставлена в ДПС, це як правило триває декілька секунд" (to reach OPENED the transaction must be
signed with the qualified key and delivered to the tax service, which usually takes a few
seconds). Status enum `ShiftStatus`: `CREATED`, `OPENING`, `OPENED`, `CLOSING`, `CLOSED`. A shift
that goes to `CLOSED` while opening "не може бути відкрита" (cannot be opened); the reason is in
`initial_transaction`.

Closing:
- "Перед закриттям зміни потрібно впевнитись, що всі минулі транзакції зміни мають кінцевий
  статус DONE" (before closing, make sure all the shift's transactions are DONE).
- With an empty body, "всі дані по Z-звіту будуть сформовані на боці серверу checkbox
  (рекомендовано)" (the Z-report is built by Checkbox, recommended). We send an empty body.
- "Рекомендуємо самостійно на своїй стороні реалізувати виконання методу закриття зміни і не
  використовувати автоматичне закриття на сайті як основний спосіб закриття касової зміни" (we
  recommend closing the shift from your own side and not relying on the cabinet's automatic
  close as the main way). `CreateShiftPayload` also has an `auto_close_at` field; the wiki does
  not describe it.

Offline limits: "не більше 36 годин підряд і 168 годин на місяць. Слідкувати за дотриманням цієї
норми потрібно клієнту, який використовує API" (no more than 36 hours in a row and 168 hours a
month; the API client must track this). The first shift must be opened online.

## Receipts

### Sale and return

`POST /api/v1/receipts/sell` creates both kinds: "Для створення чека повернення використовується
той самий метод, що і для чека продажу, але при цьому в блоці даних про товар передається
значення "is_return": true … Додатково при цьому можна передавати UUID чека продажу в полі
"related_receipt_id"" (a return uses the same method, with `"is_return": true` on the goods;
the sale receipt's UUID can also be sent in `related_receipt_id`). Response `201`
`ReceiptModel`.

Request fields the shop uses (`ReceiptSellPayload`):

| Field | Notes |
|---|---|
| `id` | uuid. "Обов'язково вкажіть унікальний UUID чеку!" (be sure to give a unique receipt UUID!). We send our `fiscal_receipts.id` |
| `goods[]` | One per order line: `good: { code, name, price }` (`code` = SKU, `price` in kopiykas per unit), `quantity` (×1000), `is_return` |
| `goods[].good.tax` | List of tax rate codes. "Не передається якщо товар не є об'єктом оподаткування" (omitted if the item is not taxable). Which codes the shop's register has depends on its setup in the Checkbox cabinet |
| `discounts[]` | Receipt-level discount: `{ type: "DISCOUNT", mode: "VALUE", value, tax_codes }`. For a receipt-wide discount, list every tax code on the receipt, "інакше сума податку не зменшиться на розмір знижки" (otherwise the tax is not reduced by the discount) |
| `payments[]` | One `CardPaymentPayload`: `{ type: "CASHLESS", value, label }`, see below |
| `delivery` | `{ email }` or `{ emails: [] }`: Checkbox emails the receipt to the customer |
| `related_receipt_id` | On a return: the sale receipt's ID |
| `rounding_mode` | "`ROUND_50` - заокруглення до 50 копійок (за правилами з 01.10.2025)" (rounding to 50 kopiykas, rules from 2025-10-01). The docs do not say whether card receipts are rounded; we omit it until checked (see "Unclear") |

For the payment label, the OpenAPI document lists allowed values including "Платіж через
інтегратора <назва інтегратора>, наприклад (LIQPAY, WAYFORPAY, EVOPAY тощо)" (payment through an
integrator, e.g. LIQPAY) and "Інтернет еквайринг" (internet acquiring). Which label applies to
monobank and LiqPay payments is a question for the accountant (see "Unclear").

`CardPaymentPayload` also has `rrn`, `auth_code`, `card_mask`, `payment_system`, `acquiring`,
`terminal` and `acquirer_and_seller`. The wiki requires `rrn`, `auth_code`, `terminal` and
`acquirer_and_seller` only for the National Cashback programme, which the shop does not join.

### Idempotency

The receipt ID is ours. A repeated `POST` with the same `id` fails with `receipt.already_exists`
(400). The queued job treats that as "already created" and reads the receipt with
`GET /api/v1/receipts/{id}`.

### Status

`ReceiptStatus`: `CREATED`, `DONE`, `ERROR`, `CANCELLATION`, `CANCELLED`. Per the workflow:
"кінцевий статус створенного чека DONE" (the final status is DONE); on `CANCELLED` or `ERROR`,
"перевірити причину та усунути" (check the reason and fix it); a long `CREATED` means contacting
Checkbox support. Poll `GET /api/v1/receipts/{id}` "не раніше, ніж за 50 мс" (no sooner than
50 ms) after creating it. A `DONE` receipt has `fiscal_code`, `fiscal_date` and `tax_url` (the
receipt in the tax service's cabinet).

`POST /api/v1/receipts/{id}/email` with a JSON array of addresses sends an existing receipt
again.

### Rate limit

"Наявний rate-limit дозволяє передавати не більше 2х чеків за одну секунду. При перевищені ліміту
- передача чеків по касі буде заблоковано на 5 секунд" (at most 2 receipts per second; above
that, receipts on the register are blocked for 5 seconds). The limit is per register, not per IP.
The receipt queue's concurrency must stay at or below this.

### The 5-minute rule

From the receipts page: "Якщо різниця в часі між запитом до ПРРО checkbox на фіскалізацію чека
та фактичним часом банківської транзакціх більше 5 хвилин, необхідно перейти в офлайн режим …
створити чек в офлайн режимі за допомогою метода /api/v1/receipts/sell-offline із передачею
змінної "fiscal_date" в тілі запиту = часу проведення банківської транзакції" (if more than
5 minutes pass between the bank transaction and the fiscalization request, switch to offline
mode and create the receipt with `/api/v1/receipts/sell-offline`, `fiscal_date` = the time of
the bank transaction).

The sentence sits in the National Cashback subsection, so whether it applies to every card
receipt is unclear (see below). It matters for us: receipts are queued, so a Checkbox or worker
outage can push a receipt past 5 minutes. Offline mode needs offline fiscal codes requested in
advance (`/api/v1/cash-registers/ask-offline-codes`, only while online) and counts against the
36-hour limit.

## Register mode

`GET /api/v1/cash-registers/info` (`X-License-Key`) returns the register, including
`offline_mode` (true = offline), `has_shift`, `is_test` and `fiscal_number`. The workflow checks
the mode "раз на пів години" (every half hour) and goes back online when the tax service is
reachable. Checkbox also switches offline on its own when the tax service times out.

`is_test` lets the shop refuse to issue receipts on a test register in production (a check like
the monobank test-token problem, Phase 3 review S1).

## Webhooks

`POST /api/v1/webhook` (`X-License-Key`, body `{ "url": ... }`) sets one URL per register for
receipt fiscalization, shift opening and closing, and cash service receipts. The response
carries `key`, a secret returned only once.

- Signature: `x-request-signature` = Base64(HMAC-SHA256(secret_key, UTF-8 request body)).
- Retries: "у разі якщо статус-код буде >= 400 або час очікування відповіді більше 10 секунд
  запит буде повторюватись протягом 24-х годин з експоненційним інтервалом (backoff-retry,
  збільшення від 1 секунди до 30 хвилин)" (on a status >= 400 or no reply within 10 seconds,
  the request is retried for 24 hours with exponential backoff from 1 second to 30 minutes).
- "Вебхуки автоматично видаляються, якщо при надсиланні запиту наш сервіс отримував помилку
  протягом доби" (webhooks are deleted automatically after a day of errors).

Webhooks are optional; polling the receipt works without them. The fiscalization ADR decides.

## Test mode

A test register and test cashier appear in the cabinet right after registration, with no tax
service setup. "У тестовому режимі фіскальні чеки не формуються, натомість створюється
візуалізація чека з поміткою Тестовий чек" (test mode creates no fiscal receipts, only a receipt
image marked "Тестовий чек"). "Ліміт на створення тестових чеків 100 в місяць" (100 test
receipts a month). Test receipts must never be given to customers as real ones.

"Ніколи не використовуйте бойову касу/касира для цілей тестування" (never use the real register
or cashier for testing): the tax service receives everything a real register sends.

## Not used

- `POST /api/v1/receipts/service` (cash in/out), currency exchange, pawnshop, cash withdrawal:
  the shop takes no cash in Phase 4 (COD cash is collected by Nova Poshta).
- Prepayment/after-payment chains (`/api/v1/prepayment-receipts/...`): for an order paid partly
  in advance and partly on delivery; the shop takes either a card payment or COD, never both.
- Checkbox's Nova Poshta waybill flow: used for COD receipts since #303, see the next section.
- Checkbox's own payment invoices, goods catalogue, orders (couriers only) and reports.
- monobank's built-in fiscalization (`items` on `invoice/create` and `invoice/cancel`, see
  `monobank/acquiring.md`): one receipt path for both providers is simpler.

## Nova Poshta waybill receipts (ETTN), for COD (read 2026-12-19, #301)

Sources: the wiki page https://wiki.checkbox.ua/uk/api/np ("Специфікація API: Інтеграція з
провайдерами ЕТТН (Нова Пошта, Укрпошта, тощо)") and the OpenAPI document, version
`2.114.0+c7617f39`. The accountant confirmed that COD orders need our own receipt; this is how
Checkbox issues one.

"Експрес-накладні в системі checkbox - це проект фіскального чека, який повʼязаний із накладною
Нової Пошти, Укрпошти, тощо та буде фіскалізовано автоматично після отримання покупцем посилки"
(an express waybill in Checkbox is a draft fiscal receipt tied to a Nova Poshta, Ukrposhta, etc.
waybill, fiscalized automatically once the customer collects the parcel).

Preconditions, quoted:

- "спершу активуйте її у вашому особистому кабінеті checkbox" (first switch the option on in the
  Checkbox cabinet).
- "дані методи API checkbox - не створюють саму ТТН ... Продавцю необхідно створити окремо ... саму
  ТТН (ІЗ КОНТРОЛЕМ ОПЛАТИ В ОБОХ ВИПАДКАХ)" (these methods do not create the waybill; the seller
  creates it separately, WITH PAYMENT CONTROL). Our COD waybills already use payment control
  (`AfterpaymentOnGoodsCost`, ADR 0020).
- "ТЕСТОВИХ ДАНИХ - НЕ ІСНУЄ. ПІДКЛЮЧИТИ ТОКЕН НОВОЇ ПОШТИ МОЖЛИВО ТІЛЬКИ НА БОЙОВУ (РЕАЛЬНУ)
  ФІСКАЛЬНУ КАСУ. ТЕСТУВАННЯ МОЖЛИВЕ ТІЛЬКИ НА РЕАЛЬНІЙ ФІСКАЛЬНІЙ КАСІ ІЗ РЕАЛЬНОЮ НАКЛАДНОЮ НОВОЇ
  ПОШТИ." (there is no test data; the Nova Poshta token can only be connected to a real register;
  testing is only possible on a real register with a real waybill.)

Operations (headers as for other register calls: `Authorization`, `X-License-Key`, and
`X-Client-Name`/`X-Client-Version`, marked required on this page). `/api/v1/np/ettn/...` is the
deprecated spelling of the same paths.

| Operation | Notes |
|---|---|
| `POST /api/v1/ettn` | Body `ETTNCreateReceiptSchema`: `receipt_body` with `goods[]` (as in a sale receipt), `payments[]` of one `{ type: "ETTN", label: "Експрес-накладна", value, ettn }` ("сума оплати у копійках - має відповідти сумі експрес-накладної НП": kopiykas, must equal the waybill's amount), optional `discounts`, `footer`, `rounding_mode`, `delivery` (`emails`, `phone`); and `senderPhone`. "Додавання проекту експрес-накладної дозволено у закритій касовій зміні" (adding a draft is allowed while the shift is closed). Answers `BaseEttnResponse` |
| `GET /api/v1/ettn/{order_id}` | The draft: `status`, `receiptId` ("UUID v4 створеного чека після отримання покупцем експрес-накладної": the receipt created once the parcel is collected), `returnReceiptId`, `rawError`, `lastCheckDate`, `totalSum`, `ettnNumber`, `id` (the `order_id`) |
| `GET /api/v1/ettn` | List of drafts, as a plain array. Query: `date_from` (`YYYY-MM-DD HH:mm:ss`, time zone not stated), `provider` (`novapost`), `limit` (at most 1000), `offset`. Checked 2026-12-24 against the OpenAPI document 2.115.0 |
| `PUT /api/v1/ettn/{order_id}` | Adds `delivery_phone` / `delivery_email` for sending the receipt |
| `DELETE /api/v1/ettn/{order_id}` | Deletes the draft; "ЕТТН має бути у статусі 'скасовано' (cancelled) або 'створено' (created)" (only while `cancelled` or `created`) |
| `PUT /api/v1/ettn/fiscalize-manually/{order_id}` | In the OpenAPI document only, with no description |

Statuses: "created - створено, done - отримано та фіскалізовано, receipt_error - помилка видачі
фіскального чека, cancelled - покупець відмовився від отримання експрес-накладної, returned -
чек повернуто" (created; done: collected and fiscalized; receipt_error: issuing the receipt
failed, see `rawError`; cancelled: the customer refused the parcel; returned: the receipt was
returned). The OpenAPI enum spells them in capitals (`CREATED`, `DONE`, `DONE_WITHOUT_SMS`,
`RECEIPT_ERROR`, `CANCELLED`, `RETURNED`); the wiki's examples use lower case.

Behaviour, quoted:

- "У разі, якщо покупець забрав посилку - касову зміну буде відкрито (якщо вона закрита), а
  фіскальний чек - видано автоматично." (When the customer collects the parcel, the shift is
  opened if closed and the receipt issued automatically.)
- "Якщо покупець відмовився від посилки - статус буде змінено на cancelled (скасовано). В такому
  випадку рекомендуємо видалити її із системи checkbox." (A refused parcel becomes `cancelled`;
  deleting the draft is recommended.)
- "Якщо покупець забрав посилку, але через деякий час вирішив відмовитись від товару - необхідно
  виконати повернення звичайним методом api/v1/receipts/sell, при цьому обовʼязково передавши
  змінну "related_receipt_id" (UUID фіскального чека продажу). Після цього статус
  експрес-накладної буде змінено на returned" (a later return is an ordinary return receipt with
  `related_receipt_id` = the sale receipt; the draft then becomes `returned`).

Unclear here: how often Checkbox checks a waybill (`lastCheckDate`), whether a webhook reports the
change (`hasWebhook` exists, no schema), what `fiscalize-manually` does, and whether `DONE` vs
`DONE_WITHOUT_SMS` matters to us. To be read from real drafts at launch (#184).

## Checked against a test register (2026-12-16, #259)

One run with the owner's test register and test cashier, through the shop's own client:

- PIN sign-in with `X-License-Key` worked; `GET /api/v1/cash-registers/info` reported
  `is_test: true`, `offline_mode: false`.
- With no shift, `GET /api/v1/cashier/shift` answers **HTTP 200 with the body `null`**.
- `POST /api/v1/shifts` with an empty object opened a shift; it was `OPENED` within about a
  second.
- `POST /api/v1/receipts/sell` created the receipt; the same `id` again was refused with
  `receipt.already_exists`; `GET /api/v1/receipts/{id}` then gave `DONE` with a `fiscal_code`
  (`TEST-…` on a test register), `fiscal_date` and a `tax_url` to cabinet.tax.gov.ua.
- `POST /api/v1/cashier/signout` answered HTTP 205.

A second run (2026-12-16, #261) through the same client:

- `POST /api/v1/shifts/close` with no body closed an open shift (Checkbox built the Z-report);
  reading the shift then gave `CLOSED`. A close with no open shift is answered by the current
  shift being `null`, so the client does nothing.
- A return receipt (`is_return: true` on every line, `related_receipt_id` = the sale receipt)
  went to `DONE` with its own `fiscal_code` and `tax_url`.

Still open: the token limit (below), and whether a receipt can be created with no open shift
(not tried: the client always opens one first).

## Unclear in the docs

To be checked with a test cashier in PR 4i, or with the accountant:

- ~~**The 5-minute rule**~~: answered by the accountant (2026-12-19): offline mode is not
  needed (ADR 0021, "Accountant's answers").
- ~~**Which payment label**~~: "Інтернет еквайринг" (accountant, 2026-12-19). Whether
  `rrn`/`auth_code` must be printed: not asked; they are not sent.
- **Labels the OpenAPI document lists for `CASHLESS`** (version 2.115.0, read 2026-12-25), among others:
  'Картка', 'Платіж через інтегратора <назва>', 'Інтернет еквайринг', 'Інтернет банкінг', 'З поточного
  рахунку'. Refunds by bank transfer use the last one (#433 R9).
- ~~**When the receipt is legally due**~~: no later than the moment the customer receives the
  order (accountant, 2026-12-19).
- **Tokens:** the sign-in page says both "1 активний касир може мати не більше 3 діючих токенів.
  Після отримання нового токену, старі - видаляються автоматично" (a cashier has at most 3 live
  tokens; old ones are deleted automatically) and "старі токени залишаються активними" (old
  tokens remain active). Signing in again on every worker start could invalidate a token another
  worker holds.
- **Rounding:** whether `rounding_mode` matters for card-only receipts.
- **Fractional quantities** (checked 2026-12-22 for ADR 0031, in the OpenAPI document at
  `https://api.checkbox.ua/api/openapi.json`, version 2.114.0; the docs and wiki pages only render
  in a browser): `GoodItemPayload.quantity` is an integer, "Кількість (Наприклад: 1 шт = 1000,
  2.25 кг = 2250)"; `GoodDetailsPayload.price` is "Вартість в копійках за quantity = 1000"; the
  receipt's `GoodItemModel` returns a `sum` per line (integer, no description). How `sum` is
  rounded when price × quantity / 1000 is not whole is **not stated**, nor whether payments must
  equal the receipt total to the kopiyka. ADR 0032 avoids the question: fabric prices per metre
  are multiples of 10 kopiykas and lengths whole 10 cm steps, so the product is always whole.
- **Whether a receipt can be created while no shift is open**, or the client must open one first
  (the workflow implies the latter).
- **Webhook body schema:** the webhook page refers to "указаною в документації схемою" (the
  schema in the documentation) but shows none.
- ~~**Tax codes**~~: the shop is a ФОП (accountant, 2026-12-19); without VAT, no tax codes.
