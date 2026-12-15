# Nova Poshta API (JSON, v2.0)

**Status: partial.** The documentation portal (https://developers.novaposhta.ua/) sits behind a
browser check that refuses automated reads, so this file is built from the live API, read on
2026-12-15 with the owner's API key, read-only calls only:

- Responses of `Address.getCities`, `Address.getSettlements`, `Address.searchSettlements`,
  `Address.getWarehouses` / `AddressGeneral.getWarehouses`, `Address.getWarehouseTypes`,
  `TrackingDocument.getStatusDocuments` and the `Common` reference lists. Values quoted below are
  exactly as returned.
- The API's own message catalogue, `CommonGeneral.getMessageCodeText` (4,053 codes, each with
  English text and a Ukrainian description). Its "X is not specified" messages show which fields
  a method checks. Codes are quoted as `code | English | Ukrainian`.

What the live API cannot show (the meaning of every field, the full list of tracking status
codes, the waybill's required properties) is listed under "Still needed from the portal". Those
parts are written before the PR that uses them (4f for waybills, 4g for tracking), not guessed.

Will be used by the directory sync (4c), checkout's pickup point (4d), waybills (4f) and tracking
(4g). Decisions built on this file go in the shipping ADR (4b). We write our own client behind
`ShippingProvider`; no Nova Poshta SDK.

## Request format

One endpoint for every method: `POST https://api.novaposhta.ua/v2.0/json/` with a JSON body:

```json
{
  "apiKey": "<key>",
  "modelName": "Address",
  "calledMethod": "getCities",
  "methodProperties": { "Page": "1", "Limit": "500" }
}
```

- The key travels in the body, so request bodies must never be logged as they are.
- Numbers in `methodProperties` are sent as strings in every call above; `"Limit": "bad"` was
  refused with `Limit is not specified`.
- `Address` and `AddressGeneral` both answered `getWarehouses` with the same result.

## Response envelope

Every response is HTTP `200`, also for errors and rate limiting:

```json
{
  "success": false,
  "data": [],
  "errors": ["Limit is not specified"],
  "warnings": [],
  "info": [],
  "messageCodes": [],
  "errorCodes": ["20000200816"],
  "warningCodes": [],
  "infoCodes": []
}
```

- Success is `success: true`; failure is read from `success`, `errors` and `errorCodes`, never
  from the HTTP status.
- Paged lists put the total in `info.totalCount` (e.g. `{"totalCount": 11250}` for cities).
- `warnings` can come with `success: true` (see tracking below).
- `errorCodes` match `CommonGeneral.getMessageCodeText`; branch on codes, not on English text.

### Rate limiting

Observed: right after a 500-row `getWarehouses` page, the next two calls returned
`success: false` with `errors: ["To many requests"]` (sic), `errorCodes: ["20000401501"]` and
`info: ["Try again after 0.5 seconds"]`, no rate-limit headers. The sync must pause between pages
and retry this code after the given delay. The documented limits are unknown (see below).

## Directory

Sizes on 2026-12-15: 11,250 cities (`getCities`) and 55,737 warehouses (`getWarehouses`, all
types). `getCities` returned 5,000 rows in one call; `getWarehouses` returned 500 and was then
rate-limited.

### Cities: `Address.getCities`

`methodProperties`: `Page`, `Limit`, optional `FindByString`, `Ref`. Fields returned:

| Field | Example | Notes |
|---|---|---|
| `Ref` | `fc5f1e3c-928e-11e9-898c-005056b24375` | City ID; warehouses point to it with `CityRef` |
| `Description` | `Абазівка (Полтавський р-н, Полтавська обл)` | Ukrainian name, district and region in brackets when needed |
| `DescriptionRu` | | Russian name. No English name in this method |
| `AreaDescription` | `Полтавська` | Region |
| `SettlementTypeDescription` | `село` | Settlement type |
| `CityID` | `2667` | Numeric ID |
| `IsBranch`, `Delivery1`…`Delivery7`, `SpecialCashCheck`, `PreventEntryNewStreetsUser` | | Meaning not documented here |

`Address.getSettlements` is a different, larger list (settlements with `DescriptionTranslit`,
e.g. `Kyiv`, coordinates, postal codes, `Warehouse`, `AddressDeliveryAllowed`). Its `Ref` is a
settlement ID, matched by `SettlementRef` on warehouses. `Address.searchSettlements` is a live
search that returns `Addresses[]` with `DeliveryCity` (the `getCities` `Ref`) and the warehouse
count; checkout must not call it (it reads Postgres, CLAUDE.md).

### Warehouses: `Address.getWarehouses`

`methodProperties`: `Page`, `Limit`, optional `CityRef`, `CityName`, `SettlementRef`. One row per
branch, parcel locker or shop counter. Fields the shop uses:

| Field | Example | Notes |
|---|---|---|
| `Ref` | `1ec09d88-e1c2-11e3-8c4a-0050568002cf` | Warehouse ID, used on the waybill |
| `Number` | `1` | Number shown to customers ("Відділення №1") |
| `Description` | `Відділення №1: вул. Пирогівський шлях, 135` | Ukrainian; `DescriptionRu` is Russian. No English |
| `ShortAddress` | `Київ, Пирогівський шлях, 135` | |
| `CityRef`, `CityDescription` | | Link to `getCities` |
| `SettlementRef` | | Link to `getSettlements` |
| `TypeOfWarehouse` | `f9316480-…` | A `getWarehouseTypes` `Ref` (below) |
| `CategoryOfWarehouse` | `Branch` | Seen: `Branch`, `Postomat`, `Store`, `DropOff` |
| `WarehouseStatus` | `Working` | Only `Working` seen in a 500-row sample; other values unknown |
| `DenyToSelect` | `0` | Seen only `0`; likely "cannot be chosen", unconfirmed |
| `PostMachineType` | `FullDayService` | Lockers: `FullDayService`, `ForResidentsOfEntrance`, `PartTime` |
| `PlaceMaxWeightAllowed`, `TotalMaxWeightAllowed` | `1100`, `20` | kg, per place / total |
| `SendingLimitationsOnDimensions`, `ReceivingLimitationsOnDimensions` | `{"Width":40,"Height":30,"Length":60}` | cm |
| `Schedule`, `Reception`, `Delivery` | `{"Monday":"08:00-21:00",…}` | `-` = closed |
| `PostalCodeUA`, `Latitude`, `Longitude`, `Phone` | | |

Lockers "для мешканців" (`ForResidentsOfEntrance`) serve one building only, e.g. "Поштомат
"Нова Пошта" №48446: вул. Зарічанська, 11 (для мешканців ОСББ …)". A general customer cannot
use them; the directory should hide them.

### Warehouse types: `Address.getWarehouseTypes`

| `Ref` | `Description` |
|---|---|
| `841339c7-591a-42e2-8233-7a0a00f0ed6f` | Поштове(ий) (branch) |
| `9a68df70-0267-42a8-bb5c-37f427e36ee4` | Вантажне(ий) (cargo branch) |
| `6f8c7162-4b72-4b0a-88e5-906948c6a92f` | Поштове відділення з обмеження ("Parcel Shop") |
| `f9316480-5f2d-425d-bc2c-ac7cd29decf0` | Поштомат (parcel locker) |
| `95dc212d-479c-4ffb-a8ab-8c1b9073d0bc` | Поштомат ПриватБанку (PrivatBank parcel locker) |

Decision 4 (#236) allows branches and lockers; which of these types count as each is for the
shipping ADR.

## Reference lists (`Common`)

| Method | Values (`Ref`) |
|---|---|
| `getServiceTypes` | `WarehouseWarehouse`, `WarehouseDoors`, `DoorsWarehouse`, `DoorsDoors`, `WarehousePostomat`, `DoorsPostomat` |
| `getTypesOfPayers` | `Sender`, `Recipient`, `ThirdPerson` |
| `getPaymentForms` | `NonCash`, `Cash` |
| `getCargoTypes` | `Parcel`, `Cargo`, `Documents`, `TiresWheels`, `Pallet` |
| `getTypesOfCounterparties` | `Organization`, `PrivatePerson` |
| `getBackwardDeliveryCargoTypes` | `Documents`, `Money` |

For the shop: a parcel from our branch to a branch is `WarehouseWarehouse`, to a locker
`WarehousePostomat`; the customer pays, so `PayerType: Recipient`, `PaymentMethod: Cash`
(decision 2).

## Waybill (`InternetDocument.save`): what the message catalogue shows

The method's property list is not readable from the API. Its validation messages name these
fields: `CitySender`, `Sender`, `SenderAddress`, `ContactSender`, `SendersPhone`,
`CityRecipient`, `Recipient`, `RecipientAddress`, `ContactRecipient`, `RecipientsPhone`,
`ServiceType`, `PayerType`, `PaymentMethod`, `CargoType`, `Weight`, `SeatsAmount`,
`OptionsSeat`, `VolumeGeneral`, `Cost`, `Description`, `DateTime`, `BackwardDeliveryData`,
`AfterpaymentOnGoodsCost`. Selected messages:

| Code | English | Ukrainian |
|---|---|---|
| `20000100533` | LastName is not specified | Прізвище не вказано |
| `20000100527` | FirstName is not specified | Ім'я не вказано |
| `20000101698` | MiddleName is not specified | По батькові не вказано |
| `20000201757` | RecipientContactName contains less than 2 words | Ім'я контакту одержувача містить менше 2 слів |
| `20000300435` | RecipientsPhone is empty | Телефон одержувача порожній |
| `20000300434` | RecipientsPhone invalid format | Невірний формат номеру телефон одержувача |
| `20000300431` | Recipient not selected | Одержувача не обрано |
| `20000400455` | DateTime cannot be less then now | Дата не може бути менше, ніж сьогодні |
| `20000200120` | Cost should be string | Вартість повинна бути рядком |

What this settles for planning:

- **Names are separate fields.** `LastName`, `FirstName` and `MiddleName` each have their own
  messages, so decision 3 (split the single `name`) holds. A single `RecipientContactName` also
  exists and needs at least two words. Which one `InternetDocument.save` uses for a private
  recipient is still to be read on the portal.
- **Cyrillic names when the recipient pays.** `20000201110 | Payer type Recipient is
  unavailable. Make Recipient data Cyrillic | Тип платника Одержувач недоступний. Зробити дані
  одержувача кирилицею`, and the same for `ContactRecipient` (`20000201111`). With decision 2
  (the customer pays Nova Poshta), checkout must accept recipient names in Cyrillic only.
- **No payment control at Nova Poshta lockers.** `20000200032 | AfterpaymentOnGoodsCost is
  disabled for Postomat NovaPoshta | Послуга Контроль оплати відключена для поштомата
  NovaPoshta`. If COD uses `AfterpaymentOnGoodsCost` ("контроль оплати"), COD orders cannot go
  to lockers. The other COD mechanism, `BackwardDeliveryData` with `Money`, has its own
  Cyrillic rule (`20000201121`).

## Tracking: `TrackingDocument.getStatusDocuments`

`methodProperties: { "Documents": [{ "DocumentNumber": "...", "Phone": "..." }] }`.

An unknown number answered `success: true` with one row: `"StatusCode": "3"`, `"Status": "Номер
не знайдено"` (number not found), and a warning keyed by the number: `{"ID_20400048799000":
"Please enter a valid phone number from the express invoice to show full information"}`. Without
the sender's or recipient's phone, only part of the data comes back, so the tracking job sends
our sender phone.

A row has about 100 fields; those the job needs: `Number`, `StatusCode`, `Status`,
`RecipientDateTime`, `WarehouseRecipientRef`, `AmountToPay`, `AfterpaymentOnGoodsCost`,
`PaymentStatus`. It also holds recipient names and phones, which must not be stored or logged.

## Still needed from the portal

Before the PR that uses each part; the owner saves these pages from a browser:

1. **Waybill (4f):** the `InternetDocument.save` page, with its full property list and the way
   to give a private-person recipient (inline name and phone, or `Counterparty.save` /
   `ContactPerson.save` first), plus `InternetDocument.delete`.
2. **Tracking (4g):** the `getStatusDocuments` page with the table of `StatusCode` values
   (delivered, refused, returned to sender, storage expired) and the maximum documents per call.
3. **Directory (4c), optional:** the `getWarehouses` page for the meaning of `WarehouseStatus`
   values other than `Working` and `DenyToSelect`, and the documented request limits.

## Unclear

- The documented rate limit and the largest allowed `Limit` per method (5,000 cities in one
  call worked; warehouses were rate-limited after 500).
- Whether `CityName` filters `getWarehouses` (a call with `CityName: Київ` reported
  `totalCount: 8140`, while `searchSettlements` lists 13,059 warehouses for Kyiv).
- English names: the directory has Ukrainian and Russian only (`getSettlements` adds a
  transliteration). The `en` storefront shows Ukrainian names unless the ADR decides otherwise.
- Whether COD uses `AfterpaymentOnGoodsCost` (payment control) or `BackwardDeliveryData` with
  `Money` (cash return), and the accountant question on COD receipts (#236).
