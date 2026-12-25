# Nova Poshta API (JSON, v2.0)

Sources:

- **The live API**, read on 2026-12-15 with the owner's API key, read-only calls: responses of
  `Address.getCities`, `Address.getSettlements`, `Address.searchSettlements`,
  `Address.getWarehouses` / `AddressGeneral.getWarehouses`, `Address.getWarehouseTypes`,
  `TrackingDocument.getStatusDocuments`, the `Common` reference lists, and the message catalogue
  `CommonGeneral.getMessageCodeText` (4,053 codes, each with English text and a Ukrainian
  description; quoted as `code | English | Ukrainian`). Values quoted below are exactly as
  returned.
- **Portal pages the owner saved** from https://developers.novaposhta.ua/ on 2026-12-16 (the
  portal refuses automated reads), quoted verbatim:
  - "Створити експрес-накладну" (`InternetDocumentGeneral` / `save`)
  - "Створити експрес-накладну на поштомат «Нова пошта»"
  - "Створити експрес-накладну до відділення (рядком)"
  - "Сформувати запит на створення експрес-накладної з додатковими послугами"
  - "Створити експрес-накладну зі зворотною доставкою"
  - "Створити контрагента" (`CounterpartyGeneral` / `save`)
  - "Видалити експрес-накладну" (`InternetDocumentGeneral` / `delete`)
  - "Трекінг" (`TrackingDocumentGeneral` / `getStatusDocuments`)
- **Three more portal pages the owner saved** on 2026-12-25, the whole section "Друковані форми"
  (`PrintGeneral`): "Маркування", "Експрес-накладна" and "Реєстри" (#440).
- **Two probes on 2026-12-16** (#249): one owner-approved write call, `Counterparty.save` with an
  empty `MiddleName`; and read-only `Counterparty.getCounterparties`,
  `getCounterpartyContactPersons`, `getCounterpartyAddresses` for the sender's references.

Will be used by the directory sync (4c), checkout's pickup point (4d), waybills (4f) and tracking
(4g). Decisions built on this file go in the shipping ADR (0020). We write our own client behind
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

## Recipient: `Counterparty.save`

"Метод save працює в моделі Counterparty і використовується для створення контрагента-отримувача.
Цей метод дозволяє створювати контрагентів-отримувачів із типом «Приватна особа»" (creates a
recipient counterparty of type "private person"). "Дані щодо отримувача вносяться лише
українською мовою" (recipient data in Ukrainian only).

`modelName: CounterpartyGeneral`, `calledMethod: save`:

| Field | Required | Notes |
|---|---|---|
| `FirstName`, `LastName` | yes | |
| `MiddleName` | marked required | По батькові. **An empty string was accepted** (probe, 2026-12-16) |
| `Phone` | yes | e.g. `380997979789` |
| `Email` | no | |
| `CounterpartyType` | yes | `PrivatePerson` |
| `CounterpartyProperty` | yes | `Recipient` |

**Response as observed** (it differs from the page): `data[0].Ref` is the account's shared
private-person counterparty (`Description: "Приватна особа"`), with no `Counterparty` field; the
recipient is `data[0].ContactPerson.data[0].Ref` (a nested envelope with its own `success`,
`errors`, ...). The waybill takes `Recipient` = `data[0].Ref` and `ContactRecipient` = the
contact person's `Ref`.

## Waybill: `InternetDocument.save`

`modelName: InternetDocumentGeneral`, `calledMethod: save`. "Накладна, створена в програмному
середовищі API, відображається у списку експрес-накладних (ЕН) в особистому кабінеті" (a waybill
created through the API shows in the cabinet's list).

### By references (what the shop uses)

| Field | Required | Shop's value |
|---|---|---|
| `PayerType` | yes | `Recipient` (#236 decision 2) |
| `PaymentMethod` | yes | `Cash` |
| `DateTime` | yes on the variants | Today, `дд.мм.рррр`; "не може перевищувати поточну дату більше ніж на 3 місяці" |
| `CargoType` | yes | `Parcel` |
| `Weight` | yes | kg, "min. 0,1" |
| `VolumeGeneral` | if no `OptionsSeat` | m³, "min. 0.0004" |
| `OptionsSeat` | lockers: yes | one seat: `volumetricVolume`, `volumetricWidth`, `volumetricLength`, `volumetricHeight` (cm), `weight`. Branch parcels send `VolumeGeneral` instead: the catalogue has `20000200225 \| OptionsSeat in must be CargoType Cargo or Pallet`, and only the locker page pairs it with `Parcel` |
| `ServiceType` | yes | `WarehouseWarehouse` (branch and locker alike, below) |
| `SeatsAmount` | yes | `1` |
| `Description` | yes | Shown on the waybill |
| `Cost` | yes | Declared value, "ціле число" (integer) hryvnias; the order total, rounded up. Default when absent: 300.01 |
| `CitySender`, `Sender`, `SenderAddress`, `ContactSender`, `SendersPhone` | yes | The shop's references (below) |
| `CityRecipient` | yes | `delivery_cities.provider_ref` |
| `Recipient`, `ContactRecipient` | yes | From `Counterparty.save` |
| `RecipientAddress` | yes | "Ідентифікатор адреси отримувача/Ідентифікатор поштомата": `pickup_points.provider_ref` |
| `RecipientsPhone` | yes | E.164 without `+` is accepted: "+380660000000, 380660000000, 0660000001" |
| `AfterpaymentOnGoodsCost` | COD only | "Контроль оплати" (payment control), e.g. `"1005"`: the order total |

Response: `Ref` ("Ідентифікатор експрес-накладної"), `IntDocNumber` (the waybill number, e.g.
`20600000002545`), `CostOnSite` ("Вартість доставки"), `EstimatedDeliveryDate` (`дд.мм.рррр`),
`TypeDocument`. "Завжди повертає код 200 навіть при логічних помилках" (always HTTP 200).

### To a Nova Poshta locker

From "Створити експрес-накладну на поштомат «Нова пошта»": the same fields with
`RecipientAddress` = the locker's ref and `ServiceType` "DoorsWarehouse, WarehouseWarehouse"
(not `WarehousePostomat`, which `Common.getServiceTypes` lists; ADR 0020 named it, this page
does not). Limits, verbatim:

- "Відправляти у поштомат можна тільки типи вантажу «Посилка» (Parcel) та «Документи»
  (Documents)."
- "Максимальне значення оціночної вартості для відправки у поштомат (параметр Cost) — 29 000 грн."
- "Максимально допустимі габарити вантажу: ширина — 40 см, довжина — 60 см, висота — 30 см."
- "Максимально допустима вага вантажу — 20 кг."
- "Під час створення відправлення можна вказувати лише одне місце на одне відправлення."
- `OptionsSeat` is required ("обов’язково потрібно вказувати параметри розмірів").

Payment control is not available at Nova Poshta lockers (`20000200032 | AfterpaymentOnGoodsCost
is disabled for Postomat NovaPoshta`), so COD orders go to branches only (ADR 0020).

### Deleting a waybill: `InternetDocument.delete`

From "Видалити експрес-накладну": "Метод delete працює в моделі InternetDocument. Цей метод
використовується для видалення експрес-накладної (інтернет-документа)."
`methodProperties: { "DocumentRefs": "<Ref>" }` (the waybill's `Ref` from `save`); the answer is
`data: [{ "Ref": "<Ref>" }]`. The page does not say until when a waybill can be deleted; the
message catalogue does:

- `20002102170 | Document already deleted | Документ уже видалено`: the shop treats it as done.
- `30001302604 | EW was created. Unable to delete document | Документ опрацьовано. Видалення
  недоступно` (processed, deletion unavailable) and `20002102451 | Cannot delete closed document |
  Не вдається видалити закритий документ`: refused once Nova Poshta handles the parcel.

### Other variants (not used)

- **"До відділення (рядком)"**: the recipient as text, with no counterparty call:
  `RecipientName` ("ПІБ отримувача", e.g. "Іванов Іван Іванович"), `RecipientCityName`,
  `RecipientArea`, `RecipientAreaRegions`, `RecipientAddressName` ("Номер відділення"),
  `SettlementType`. Not used: the city is matched by name, and many settlements share one.
- **Cash return** (`BackwardDeliveryData` with `CargoType: Money`): the money travels back as a
  transfer. ADR 0020 chose payment control instead.

### Names and Cyrillic (message catalogue)

- `20000201110 | Payer type Recipient is unavailable. Make Recipient data Cyrillic | Тип платника
  Одержувач недоступний. Зробити дані одержувача кирилицею`, and `20000201111` for
  `ContactRecipient`. With the recipient paying, names are Cyrillic only (checkout, #245).
- `20000100533 | LastName is not specified`, `20000100527 | FirstName is not specified`,
  `20000101698 | MiddleName is not specified` (an empty `MiddleName` still passed on
  `Counterparty.save`).
- `20000300434 | RecipientsPhone invalid format`, `20000400455 | DateTime cannot be less then
  now`, `20000200120 | Cost should be string`.

### The shop's sender references

Not on the saved pages; verified read-only against the live API (2026-12-16):

- `Counterparty.getCounterparties` with `CounterpartyProperty: Sender`: the sender's `Ref`
  (`Sender`) and `City` (`CitySender`).
- `Counterparty.getCounterpartyContactPersons` with that `Ref`: the contact's `Ref`
  (`ContactSender`) and `Phones` (`SendersPhone`).
- `Counterparty.getCounterpartyAddresses`: empty for the owner's private-person sender. For
  sending from a branch, `SenderAddress` is the sending branch's warehouse ref (see "Unclear").

## Tracking: `TrackingDocument.getStatusDocuments`

`modelName: TrackingDocumentGeneral`. `methodProperties: { "Documents": [{ "DocumentNumber":
"...", "Phone": "..." }] }`: "Метод дозволяє переглядати інформацію одночасно до 100
відправлень" (up to 100 parcels per call). With the API key and a phone from the waybill, the
full data comes back; without the phone, a warning asks for it.

### Status codes

Verbatim from the page's table ("Актуальні статуси трекінгу"):

| Code | Status |
|---|---|
| 1 | Відправник самостійно створив цю накладну, але ще не надав до відправки |
| 2 | Видалено |
| 3 | Номер не знайдено |
| 4 | Відправлення у місті ХХXХ (статус для міжобласних відправлень) |
| 41 | Відправлення у місті ХХXХ (статус для послуг «Локал стандарт» і «Локал експрес» — доставка в межах міста) |
| 5 | Відправлення прямує до міста YYYY |
| 6 | Відправлення у місті YYYY, орієнтовна доставка до ВІДДІЛЕННЯ-XXX dd-mm. Очікуйте додаткове повідомлення про прибуття |
| 7 | Прибув на відділення |
| 8 | Прибув на відділення (завантажено в Поштомат) |
| 9 | Відправлення отримано |
| 10 | Відправлення отримано %DateReceived%. Протягом доби ви одержите SMS-повідомлення про надходження грошового переказу та зможете отримати його в касі відділення «Нова пошта» |
| 11 | Відправлення отримано %DateReceived%. Грошовий переказ видано одержувачу |
| 12 | Нова пошта комплектує ваше відправлення |
| 15 | Відправлення вже в дорозі до України |
| 101 | На шляху до одержувача |
| 102 | Відмова від отримання (відправником створено замовлення на повернення) |
| 103 | Відмова від отримання |
| 104 | Змінено адресу |
| 105 | Припинено зберігання |
| 106 | Одержано і створено ЕН зворотної доставки |
| 107 | Відправлення переміщено з пункту видачі замовлень (PUDO) до основного відділення, яке його обслуговує |
| 111 | Невдала спроба доставки через відсутність одержувача на адресі або зв'язку з ним |
| 112 | Дата доставки перенесена одержувачем |
| 124 | Знищено внаслідок ворожої атаки |

There is no single "returned to the sender" code: a refused or uncollected parcel goes back on a
new waybill (`LastCreatedOnTheBasisNumber`, `LastCreatedOnTheBasisDocumentType`), and
`DateReturnCargo` is its return date. The mapping to our shipment statuses is decided in 4g.

### Fields the tracking job uses

`Number`, `StatusCode`, `Status`, `DateScan` ("Дата сканування, що призвела до формування
статусу"), `RecipientDateTime` ("Дата, коли отримувач забрав вантаж"), `ActualDeliveryDate`,
`DateReturnCargo`, `LastCreatedOnTheBasisNumber`, `ScheduledDeliveryDate`, `DatePayedKeeping`
("Дата початку платного зберігання"), `AfterpaymentOnGoodsCost` ("Контроль оплати"). Rows also
hold `RecipientFullName`, `PhoneRecipient` and other personal data, which are never stored or
logged.

## Unclear

- **`SenderAddress` for sending from a branch**: the page says it comes from "Список адрес
  контрагента", which is empty for the owner's sender; common practice is the sending branch's
  warehouse ref. Checked with the first real waybill (owner's approval).
- **`AfterpaymentOnGoodsCost`**: whole hryvnias or with kopiykas, and whether the service needs a
  contract with Nova Poshta. Checked with the first real COD waybill.
- **`InternetDocument.save` idempotency**: the saved pages name no client-supplied reference to
  send with a waybill and no method to list or search waybills by one, so a save whose answer was
  lost cannot be checked through the API (ADR 0020: staff check the cabinet).
- **`Counterparty.save` duplicates**: whether repeated calls with the same person return the same
  contact or add another ("Рекомендовано проводити оновлення довідника один раз на місяць").
- The documented rate limit and the largest allowed `Limit` per method (5,000 cities in one
  call worked; warehouses were rate-limited after 500).
- Whether `CityName` filters `getWarehouses` (a call with `CityName: Київ` reported
  `totalCount: 8140`, while `searchSettlements` lists 13,059 warehouses for Kyiv).
- English names: the directory has Ukrainian and Russian only (`getSettlements` adds a
  transliteration); the `en` storefront shows Ukrainian names (ADR 0020).

## Printing (#440)

Not part of the JSON API: files at addresses on `https://my.novaposhta.ua`, **with the API key in the
address**. So only the API may ask for them; the address never goes to a browser or a log.
`<EN>` is a waybill number or its `Ref`.

| What | Address after `https://my.novaposhta.ua` |
| --- | --- |
| Labels on A4, six to a sheet, PDF | `/orders/printMarking85x85/orders[]/<EN>/type/pdf8/apiKey/<key>` |
| Labels 100 × 100 mm for a Zebra printer, PDF | `/orders/printMarking100x100/orders[]/<EN>/type/pdf/apiKey/<key>/zebra` |
| Several labels, A4, PDF | `/orders/printMarking85x85/orders/<EN>,<EN>,.../type/pdf8/apiKey/<key>/limit/106/page/1` |
| Several labels, Zebra, PDF | `/orders/printMarking100x100/orders/<EN>,<EN>,../type/pdf/zebra/zebra/apiKey/<key>/limit/106/page/1` |
| The waybill itself, PDF | `/orders/printDocument/orders[]/<EN>/type/pdf/apiKey/<key>` |
| Several waybills, PDF | `/orders/printDocument/orders[]/<EN>/orders[]/<EN>/type/pdf/apiKey/<key>` |
| Several waybills, HTML | `/orders/printDocument/orders/<EN>,<EN>/type/html/apiKey/<key>` |
| A register, one per request, PDF | `/scanSheet/printScanSheet/refs[]/<Ref or number>/type/pdf/apiKey/<key>` |

`type/html` instead of the PDF type gives a page. For A4 labels the PDF type is `pdf8`, not `pdf`.

- How many: "За замовчуванням максимальна кількість маркувань становить 100. Для збільшення ліміту та
  реалізації пагінації використовуються параметри limit та page."
- Where labels go: "Маркування розміщується: на кожному місці відправлення, якщо клієнт здійснює
  приймання-передачу відправлень за реєстром. на кожному місці відправлень, починаючи з другого,
  якщо клієнт здійснює приймання-передачу без реєстру (на першому місці відправлення розміщується
  друкована форма експрес-накладних)."

Unclear in the docs:

- What comes back for an unknown or deleted waybill, or a wrong key: no status or body is described.
  Check that the answer really is a PDF before passing it on.
- Whether several waybills really come as one PDF (`printDocument`): the PDF example repeats
  `orders[]/<Ref>`, but with the same `Ref` twice; the example with two numbers is HTML.
- Whether branches accept a label on a single-place parcel without a register. The rule above asks for
  the printed waybill there.
