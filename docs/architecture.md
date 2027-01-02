# Architecture: domain model

How the shop's data is divided between API modules, how the tables relate, and how modules
talk to each other. The system overview is in `PROJECT_BRIEF.md` (section 3); the order
lifecycle is in [ADR 0011](adr/0011-order-state-machine.md).

This file is the design. Once a module's tables exist, its Drizzle schema in `apps/api` is
the source of truth, and any PR that changes the schema updates this file in the same PR.

## Scope

The ERD covers the whole domain, but each module's tables are created in the phase that
first used them, because untested tables tend to be designed wrong (all exist now):

| Phase | Tables |
|---|---|
| 1 | catalog, orders, inventory |
| 2 | users, sessions, audit_log |
| 3 | carts, payments, outbox_events |
| 4 | discounts, refunds, shipping, fiscalization |

Columns that depend on a provider's API (monobank, LiqPay, Checkbox, Nova Poshta) are
generic here (`provider_ref`, `dedup_key`) and are defined when the provider's docs are
added to `docs/vendor/`.

## Table ownership

A module never reads or writes another module's tables (ADR 0001). It calls that module's
exported service, which may take the caller's transaction, or reacts to its events.

| Module | Tables |
|---|---|
| users | `users`, `sessions`, `second_factors`, `second_factor_recovery_codes`, `addresses` |
| catalog | `categories`, `products`, `product_variants`, `product_images`, `photo_sizes`, `product_details`, `details_templates`, `product_popularity`, `search_counts`, `hidden_searches`, `category_old_slugs`, `product_old_slugs`, `back_in_stock_requests` (ADR 0055) |
| inventory | `stock_levels`, `inventory_reservations` |
| cart | `carts`, `cart_items` |
| checkout | `discount_codes`, `discount_redemptions`, `cod_blocks` |
| orders | `orders`, `order_items`, `order_status_history` |
| payments | `payments`, `payment_events`, `refunds`, `payout_checks` |
| shipping | `shipments`, `delivery_cities`, `pickup_points` |
| fiscalization | `fiscal_receipts` |
| notifications | `email_messages` |
| settings | `shop_settings` (ADR 0048), `page_versions` (ADR 0053) |
| support | `support_messages` (ADR 0049), `support_requests` (ADR 0057) |
| assistant | none: it answers from the staff guide, reads orders and products through their services, and stores nothing (ADR 0038) |
| platform (shared infrastructure) | `outbox_events`, `audit_log` |

- **Sessions** live in Postgres, not Redis, so signing in keeps working during a Redis
  outage (ADR 0012).
- **Stock** belongs to inventory, not to `product_variants`, so checkout can lock and change
  it without writing catalog tables.
- **Measures** (ADR 0032): a variant is counted in pieces or, for fabric, in 10 cm steps;
  quantities are whole numbers either way, and a fabric's price is stored per 10 cm and shown
  per metre. A product's variants share one measure. A cart line of fabric must be at least the variant's
  minimum, the minimum plus whole steps, and at most 100 m; order items keep the measure, so
  counts ("N товарів" = pieces plus one per fabric line), emails ("1,3 м") and receipts (Checkbox
  gets fabric in metres) read right later. The storefront picks a length on the product page (a field in metres,
  − / + by the step, quick 1, 2 and 5 m) and shows lines as "1,3 м"; it reads what was typed but
  never rounds it, and the API remains the judge of what fits (#374). A product may have typed details (composition,
  width and density for fabric, pattern, care) and each variant one or two colour families with a
  shade, which the catalog filters by (ADR 0033): `GET /store/products` takes the filters and
  returns the total, with what is sold out last unless sorted by relevance (#779), `GET /store/facets` counts each option with every filter but its own group's.
  `GET /store/suggestions` answers the search panel while a customer types (#395): up to 3 categories
  and 4 products by the same search, through the storefront's `/api/suggestions`.
  Popular searches (ADR 0035) are counted per day and text, never by customer; a daily job deletes
  them after 90 days. Popular fabrics (ADR 0036) are ranked by how many customers bought them; an
  hourly job counts them from the query orders exports (`fabricBuyers`) into the catalog's own
  table. The
  storefront shows them as E1's filter groups with counts, the total under the heading, the details
  on cards ("100% бавовна · 220 см", colour squares) and a specs list on the product page (#381). The
  product page (#383) puts the gallery, which stays in view, beside the name, key facts and purchase
  area; up to six spec rows follow them from 1024 px, a longer list (and any below 1024 px) goes
  under both columns, in two columns when long; then the description, folded past four lines,
  and four other products of the category. Each attribute is its own choice (colour squares, size
  buttons) linking to the variant that keeps the other choices, else to one in stock, and struck out
  only when every variant with it is sold out (#432); on a phone a bar with the length,
  the total and "Додати в кошик" follows once the main button scrolls away, submitting the same form.
- **Checkout** orchestrates cart, inventory, orders and payments; the only tables it owns
  are for discount codes and cash-on-delivery blocks (#299). An account's block also holds for
  orders with the account's email, confirmed or not, placed by a guest or from another account, so
  signing out does not avoid it (#423 M7). What waits for a person
  (`GET /admin/attention`, #477) is put together there too: payments, fiscalization and shipping
  each say through `needingStaff()` what of their own does, and the overview's counts and the order
  list's filters use the same answers.
- **Platform tables** are written through `OutboxService` and `AuditService`, inside the
  calling module's transaction.

## Conventions

- `id uuid PRIMARY KEY DEFAULT uuidv7()` (Postgres 18). Code may pass its own UUIDv7.
- Every table has `created_at` and `updated_at` (`timestamptz NOT NULL`); `updated_at` is set
  by Drizzle's `$onUpdate`. They are left out of the diagrams below. Only `search_counts` has
  neither them nor an `id`, because it must not tell when a search was made (ADR 0035).
- Money: `<name>_amount integer` in minor units with `CHECK (<name>_amount >= 0)`, and
  `currency char(3) NOT NULL DEFAULT 'UAH'`. An order has one currency; its rows use it.
- Statuses and kinds: `text` with a `CHECK` listing the allowed values, not Postgres enums.
- Optimistic concurrency: `version integer NOT NULL DEFAULT 1` (`CHECK > 0`) on rows staff
  edit (categories, products, product variants, product images); see docs/api-conventions.md.
- Soft delete: `deleted_at timestamptz` on catalog tables. Rows other tables refer to are
  never hard-deleted.
- Translatable text: `jsonb` `{ "uk": "...", "en": "..." }`, `uk` required, validated with Zod.
- Phones in E.164 (`+380...`). Emails stored lower-cased.

## Overview

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ addresses : has
    users ||--o{ orders : places
    users |o--o| carts : owns
    categories ||--o{ categories : parent_of
    categories ||--o{ products : contains
    products ||--|{ product_variants : has
    products ||--o{ product_images : has
    product_variants ||--|| stock_levels : stocked_as
    product_variants ||--o{ inventory_reservations : reserved_by
    product_variants ||--o{ cart_items : in
    product_variants ||--o{ order_items : sold_as
    carts ||--o{ cart_items : contains
    orders ||--|{ order_items : contains
    orders ||--|{ order_status_history : records
    orders ||--|{ inventory_reservations : holds
    orders ||--o{ payments : paid_by
    orders ||--o{ refunds : refunded_by
    orders ||--o{ shipments : shipped_as
    orders ||--o{ fiscal_receipts : receipted_by
    orders |o--o| discount_redemptions : uses
    discount_codes ||--o{ discount_redemptions : redeemed_as
    payments ||--o{ payment_events : updated_by
    payments ||--o{ refunds : returned_by
    delivery_cities ||--o{ pickup_points : has
    pickup_points ||--o{ orders : delivers_to
    pickup_points ||--o{ addresses : saved_as
```

`outbox_events` and `audit_log` refer to rows of any module by type and ID, without foreign
keys, so they are not drawn.

## Users and catalog

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o| second_factors : has
    second_factors ||--o{ second_factor_recovery_codes : has
    users ||--o{ addresses : has
    categories ||--o{ categories : parent_of
    categories ||--o{ products : contains
    categories ||--o{ category_old_slugs : "was at"
    products ||--o{ product_old_slugs : "was at"
    products ||--|{ product_variants : has
    products ||--o{ product_images : has
    products ||--o| product_details : described_by
    products ||--o| product_popularity : ranked_by
    users {
        uuid id PK
        text email UK "lower-cased"
        text password_hash "Argon2id"
        text first_name
        text last_name
        text paternal_name "nullable"
        text phone "E.164, nullable; unconfirmed, not unique, only fills in checkout"
        text role "customer | staff | admin"
        text locale "uk | en"
        timestamptz email_verified_at "null until verified; staff roles need it"
        text email_verification_token_hash UK "SHA-256 of the live token, nullable"
        timestamptz email_verification_expires_at "24 h after the token was issued"
        text password_reset_token_hash UK "SHA-256 of the live reset token, nullable"
        timestamptz password_reset_expires_at "1 h after the reset email was sent"
        timestamptz deleted_at "null; else the row names nobody (#597)"
    }
    sessions {
        uuid id PK
        text token_hash UK "SHA-256 of the token"
        uuid user_id FK
        timestamptz expires_at "sliding"
        timestamptz absolute_expires_at "staff only"
        timestamptz last_seen_at
        text user_agent "truncated, no IP"
        timestamptz second_factor_passed_at "null: not passed (ADR 0037)"
    }
    second_factors {
        uuid id PK
        uuid user_id FK "unique; staff and admins only"
        text secret_sealed "AES-256-GCM, SECOND_FACTOR_KEY; null until confirmed"
        text pending_secret_sealed "a set-up in progress, nullable"
        int last_used_step "a code works once"
    }
    second_factor_recovery_codes {
        uuid id PK
        uuid second_factor_id FK
        text code_hash "SHA-256; unique per second factor"
        timestamptz used_at "nullable"
    }
    addresses {
        uuid id PK
        uuid user_id FK
        uuid pickup_point_id FK "pickup_points"
        text recipient_name
        text recipient_phone "E.164"
        bool is_default "one per user"
    }
    categories {
        uuid id PK
        uuid parent_id FK "nullable"
        text slug UK
        jsonb name "uk, en"
        jsonb description "uk, en, nullable: under its products (#630), Markdown (#636)"
        jsonb seo_title "uk, en, nullable: for search engines"
        jsonb seo_description "uk, en, nullable"
        int sort_order
        text image_key UK "nullable: its newest product's image is shown"
        timestamptz deleted_at
    }
    products {
        uuid id PK
        uuid category_id FK
        text slug UK
        jsonb name "uk, en"
        jsonb description "uk, en, Markdown (#636)"
        jsonb seo_title "uk, en, nullable: for search engines (#630)"
        jsonb seo_description "uk, en, nullable"
        text status "draft | active | archived"
        int sample_price_amount "> 0, fabric only; null: no samples (ADR 0034)"
        timestamptz deleted_at
    }
    category_old_slugs {
        text slug PK "a former address (#626)"
        uuid category_id FK
    }
    product_old_slugs {
        text slug PK "a former address (#626)"
        uuid product_id FK
    }
    product_variants {
        uuid id PK
        uuid product_id FK
        text sku UK
        int price_amount ">= 0, for one quantity"
        char currency
        jsonb attributes "flat key/value, Zod-validated"
        text measure "piece | length (10 cm steps)"
        int min_quantity "1 for pieces"
        int quantity_step "1 for pieces"
        text_array color_families "0-2 of 12 families (ADR 0033)"
        text swatch_hex "#rrggbb, nullable"
        timestamptz deleted_at
    }
    search_counts {
        date day PK "UTC (ADR 0035)"
        text locale PK "uk | en"
        text query PK "lower-case"
        int searches "> 0"
    }
    product_popularity {
        uuid product_id PK,FK
        int buyers "> 0; customers in the last 90 days (ADR 0036)"
    }
    hidden_searches {
        uuid id PK
        text query UK "kept from customers by staff"
    }
    product_details {
        uuid product_id PK "FK products"
        jsonb composition "fibre + percent, sums to 100"
        text fibre_group "main fibre from 80%, or mixed"
        int width_cm "fabric only"
        int density_gsm "fabric only"
        text pattern
        jsonb care "uk, en"
        jsonb extra "label + value rows, by language (#385)"
    }
    details_templates {
        uuid id PK
        text name UK "for staff, any case"
        jsonb fields "names of extra rows, by language (#719)"
        int version
    }
    product_images {
        uuid id PK
        uuid product_id FK
        uuid variant_id FK "nullable, same product"
        text s3_key UK "products/{product_id}/{uuid}.{ext}"
        jsonb alt "uk, en"
        int sort_order ">= 0, then id"
    }
    photo_sizes {
        uuid id PK
        text original_key UK "a product's or category's photo, no foreign key"
        int_array widths "smaller copies, by shorter side; empty: none"
        timestamptz started_at "while they are being made"
        int version "which set of sizes was made"
    }
```

## Inventory, cart and checkout

```mermaid
erDiagram
    product_variants ||--|| stock_levels : stocked_as
    product_variants ||--o{ inventory_reservations : reserved_by
    orders ||--|{ inventory_reservations : holds
    carts ||--o{ cart_items : contains
    product_variants ||--o{ cart_items : in
    discount_codes ||--o{ discount_redemptions : redeemed_as
    orders |o--o| discount_redemptions : uses
    stock_levels {
        uuid variant_id PK, FK
        int on_hand ">= 0"
        int reserved "0 <= reserved <= on_hand"
        int version "raised by every change"
    }
    inventory_reservations {
        uuid id PK
        uuid order_id FK
        uuid variant_id FK "stock_levels"
        int quantity "> 0"
        text status "active | consumed | released"
    }
    carts {
        uuid id PK
        uuid user_id FK "customer carts; unique when set"
        text guest_token_hash UK "guest carts; SHA-256 of the cookie token"
        timestamptz expires_at "guests only: 30 days after the last change"
    }
    cart_items {
        uuid id PK
        uuid cart_id FK
        uuid variant_id FK
        text kind "product | sample; unique with cart and variant (ADR 0034)"
        int quantity "> 0; 1 for a sample"
    }
    discount_codes {
        uuid id PK
        text code UK "upper-cased, A-Z 0-9 -"
        text kind "percent | fixed"
        int value "percent 1-100 or minor units"
        int min_order_amount
        timestamptz starts_at "nullable"
        timestamptz ends_at "nullable"
        int max_redemptions "nullable"
        int redemption_count "kept under the code's lock"
        boolean active
        int version
    }
    discount_redemptions {
        uuid id PK
        uuid discount_code_id FK
        uuid order_id FK, UK
        uuid user_id FK "nullable"
        text customer_phone "E.164, once per customer"
        text customer_email "once per customer"
        int amount
        text status "active | released"
    }
    cod_blocks {
        uuid id PK
        text phone "E.164, or null for an account block"
        uuid user_id FK "or null for a phone block"
        text reason
        uuid created_by FK
        timestamptz lifted_at "null while active; the record stays"
        uuid lifted_by FK
    }
```

## Orders and payments

```mermaid
erDiagram
    orders ||--|{ order_items : contains
    orders ||--|{ order_status_history : records
    orders ||--o{ payments : paid_by
    payments ||--o{ payment_events : updated_by
    orders ||--o{ refunds : refunded_by
    payments ||--o{ refunds : returned_by
    orders {
        uuid id PK
        bigint number UK "from a sequence, shown to customers"
        uuid user_id FK "users; nullable for guests"
        text access_token_hash UK "guest orders only: opens the order page"
        text access_token_sealed "guest checkout orders: the token, encrypted, for a repeat"
        text checkout_fingerprint "hash of the checkout request, compared on a repeat"
        text status "ADR 0011 states"
        text payment_method "card | cod"
        text customer_email
        text customer_phone "E.164"
        text customer_last_name "Ukrainian letters (#245)"
        text customer_first_name
        text customer_paternal_name "optional"
        uuid pickup_point_id FK "pickup_points; set by checkout, null before #245"
        jsonb delivery_snapshot "the point as at purchase, or as staff corrected it; set with pickup_point_id"
        char currency
        int subtotal_amount
        int discount_amount
        int shipping_amount
        int total_amount "= subtotal - discount + shipping"
        timestamptz payment_due_at "card, pending_payment only"
        timestamptz status_changed_at "set by the database on status change"
        text locale "uk | en"
    }
    order_items {
        uuid id PK
        uuid order_id FK
        uuid variant_id FK
        jsonb product_name "snapshot, uk and en"
        text sku "snapshot"
        jsonb variant_attributes "snapshot, e.g. size and colour"
        int unit_price_amount "snapshot, for one quantity"
        int quantity "> 0, pieces or 10 cm steps"
        int line_total_amount "= unit price x quantity"
        text measure "snapshot: piece | length"
        text kind "product | sample; unique with order and variant (ADR 0034)"
    }
    order_status_history {
        uuid id PK
        uuid order_id FK
        text from_status "nullable for the first row"
        text to_status
        text event
        text actor_type "customer | staff | system"
        uuid actor_id FK "users, nullable for system"
        text note "staff's reason, e.g. a cancel (#247)"
    }
    payments {
        uuid id PK
        uuid order_id FK
        text method "card | cod"
        text provider "monobank | liqpay | nova_poshta"
        text provider_ref "UK with provider; null for COD and until the provider answers"
        text status "created | processing | succeeded | failed | expired"
        int amount
        char currency
        text idempotency_key UK "card attempts, from the Idempotency-Key header"
        jsonb payment_action "redirect URL or form fields, replayed for the same key"
        timestamptz expires_at "card attempts: when the invoice stops accepting payment"
        timestamptz provider_modified_at "stale-update check"
        timestamptz settled_at "money reached our account"
        text failure_reason
        text excess_reason "duplicate | order_not_payable; money to return (ADR 0019)"
    }
    payment_events {
        uuid id PK
        text provider
        text dedup_key "UK with provider"
        uuid payment_id FK "nullable until matched"
        text outcome "applied | stale | ignored"
        jsonb payload "card data removed"
    }
    refunds {
        uuid id PK "also monobank extRef"
        uuid order_id FK
        uuid payment_id FK "UK among refunds not failed"
        text reason "order | excess | manual"
        text method "provider | bank_transfer"
        text status "pending | processing | succeeded | failed"
        int amount "always the full payment amount"
        char currency
        timestamptz provider_modified_at
        text failure_reason "the provider's code when it refused"
        timestamptz last_checked_at "reconciliation of processing refunds"
        text reference "the bank's payment number, bank transfers only"
        uuid recorded_by FK "users; bank transfers recorded by staff"
    }
    payout_checks {
        uuid id PK
        date day UK "a Kyiv day the payout check finished"
    }
```

## Shipping, fiscalization and platform

```mermaid
erDiagram
    delivery_cities ||--o{ pickup_points : has
    orders ||--o{ shipments : shipped_as
    orders ||--o{ fiscal_receipts : receipted_by
    payments |o--o| fiscal_receipts : sale_receipt
    refunds |o--o| fiscal_receipts : return_receipt
    shipments {
        uuid id PK
        uuid order_id FK "one live (not failed) per order"
        uuid pickup_point_id FK
        text carrier "nova_poshta"
        text status "queued | creating | created | failed | cancelled | in_transit | arrived | delivered | returning | returned | lost"
        text return_waybill_number "the waybill a refused parcel travels back on"
        timestamptz last_tracked_at "tracking every 2 h; stops after 60 days"
        timestamptz claimed_until "while a request or the job calls Nova Poshta"
        text recipient_ref "Counterparty.save, reused on retries"
        text waybill_number UK "with carrier; set when created"
        int delivery_cost_amount "Nova Poshta's charge, kopiykas"
        int declared_value_amount "the order total"
        int cod_amount "payment control, COD only"
        int weight_grams "and length, width, height in cm, from staff"
        jsonb error_codes "Nova Poshta's codes when refused"
    }
    delivery_cities {
        uuid id PK
        text carrier "nova_poshta"
        text provider_ref "UK with carrier"
        text name "Ukrainian; the carrier has no English names (ADR 0020)"
        text region
        bool is_active
    }
    pickup_points {
        uuid id PK
        uuid city_id FK
        text carrier "nova_poshta"
        text provider_ref "UK with carrier"
        text kind "branch | locker; COD orders: branch only"
        text number "shown to customers"
        text address "Ukrainian"
        bool is_active "false when gone from the directory or not offered"
    }
    fiscal_receipts {
        uuid id PK
        uuid order_id FK
        text kind "sale | return"
        uuid payment_id FK, UK "sale receipts: card or COD payment"
        uuid refund_id FK, UK "return receipts"
        text status "pending | issued | failed"
        int amount
        uuid related_receipt_id FK "return receipts: the sale receipt"
        text fiscal_code "from Checkbox once issued, or typed by staff"
        text tax_url
        timestamptz issued_at
        text failure_reason "Checkbox's status or error code; staff decide"
        timestamptz recorded_at "issued by hand and recorded by staff (#433)"
        uuid recorded_by FK "the staff member"
        text waybill_number "COD sale receipts: the waybill its draft is under"
        text draft_ref "COD: the draft's ID at Checkbox"
        uuid provider_receipt_id "COD: the receipt Checkbox made from the draft"
    }
    email_messages {
        uuid id PK
        text dedup_key UK "eventId.template"
        text template
        text locale "uk | en"
        text recipient_hash "SHA-256, no address stored"
        text status "pending | sent | failed"
        text provider_message_id "SES MessageId"
        timestamptz sent_at
        text failure_reason "the provider's error name, gave_up or outdated"
    }
    outbox_events {
        uuid id PK
        text event_type "e.g. order.paid"
        text aggregate_type
        uuid aggregate_id
        jsonb payload "IDs and small facts, no personal data"
        timestamptz published_at "null until the relay publishes it"
        text request_id "the request that caused it; null for scheduled work"
        text traceparent "W3C; null until the API creates traces itself"
    }
    audit_log {
        uuid id PK
        uuid actor_id FK "users, nullable for system"
        text action "entity.verb, e.g. user.role_changed"
        text entity_type
        uuid entity_id
        jsonb changes "field: from/to; no secrets or full PII"
        text request_id "or job reference"
    }
```

## Key constraints

Rules that must always hold are enforced by the database, not only in code (ADR 0004).

- **Foreign keys, including between modules,** with `ON DELETE RESTRICT`, and an index on
  every foreign key (a partial index counts only if it leaves out nothing but NULLs). One database
  makes them cheap; extracting a module later means dropping the ones that cross its boundary. Drizzle declares a foreign key with the referenced table,
  so a module's `*.schema.ts` may import another module's schema for that alone; the lint rule
  keeps every other file away from other modules' tables.
- **Stock:** `CHECK (on_hand >= 0)`, `CHECK (reserved >= 0 AND reserved <= on_hand)`.
  Reservations change `reserved` inside the same transaction, with the `stock_levels` row
  locked `FOR UPDATE`. A reservation points at the stock row, so only a stocked variant can be
  reserved. Even if two checkouts race for the last unit, `reserved <= on_hand` lets only one
  commit (covered by an integration test). `InventoryService` locks stock rows in variant-ID order, so
  checkouts sharing variants never deadlock, and reserves all of an order's lines or none (#163). Every variant has exactly one stock row, created
  through `InventoryService` in the transaction that creates the variant (#77; migration
  `0007` added rows for older variants). Staff count what is free to sell, without the
  goods of open orders, and `InventoryService` sets `on_hand` to that count plus `reserved`, under
  the row lock. So a packed parcel is taken off once, when Nova Poshta accepts it (#484 W1). The
  change is compare-and-set on the row's `version` (409 `stock_changed`): an order, a
  cancellation, an accepted parcel or a colleague's change since the page was opened refuses it,
  also when together they bring the numbers back to what the page showed. Drizzle raises the
  version in every `update()` of the table, as it sets `updated_at`, so no write in the app can
  forget it; raw SQL and data migrations must raise it themselves.
- **Rules no CHECK can see** (they span rows), kept by the writing service in one transaction:
  `stock_levels.reserved` equals the sum of the variant's active reservations; order item line
  totals add up to `orders.subtotal_amount`; every status change writes
  `order_status_history`.
- **Quantities:** `CHECK (quantity > 0)` on reservations, cart items and order items.
  `UNIQUE (order_id, variant_id)` on reservations and `UNIQUE (cart_id, variant_id)` on cart
  items.
- **Order totals:** `CHECK (total_amount = subtotal_amount - discount_amount +
  shipping_amount)` and `CHECK (line_total_amount = unit_price_amount * quantity)`.
  `payment_due_at` is set only for card orders, and always while one waits for payment.
- **Guest orders:** a `CHECK` gives every guest order (no `user_id`) the hash of its own
  access token and a customer's order none; the token opens `/store/orders/{id}` (#165).
  A signed-in customer whose email is verified also sees and acts on the guest orders placed
  with that email (#269), matched by `customer_email` among orders without `user_id`. The
  order is never moved into the account, so its guest link and payment keep working; an
  unverified address shows nothing (3h decision 4).
- **Statuses:** a `CHECK` on every status column. For orders the database also keeps the state
  machine (#113), even for writes that skip the code:
  - a trigger accepts a new order only at its first status (`pending_payment` for card,
    `confirmed` for COD), and a status or payment method change only if it is in
    `TRANSITIONS`; a test tries every combination against the code;
  - `CHECK`s keep statuses only one method reaches (`pending_payment`, `paid` for card;
    `confirmed`, `returned` for COD) to that method;
  - `order_status_history` is append-only (a trigger, as for `audit_log`), each row is a step
    from `TRANSITIONS` (a `CHECK` built from it), and an order has one `order_placed` row;
  - a trigger sets `status_changed_at` from the database clock whenever the status changes
    (#137), so the completion job never sees a stale time.
- **Payments:** `UNIQUE (provider, provider_ref)`; a `CHECK` pairs `method = 'cod'` with
  `provider = 'nova_poshta'` and `card` with the card providers. An order may have several
  `succeeded` payments: a customer can pay at both providers, or after the order was
  cancelled. Every one is recorded, and the extra ones carry `excess_reason` so their money
  goes back (ADR 0019). A unique index here would reject the second payment, and the money
  would go unrecorded. A trigger (migration `0051`) accepts a status change only if it is in
  `PAYMENT_STATUS_TRANSITIONS` (`src/payments/payment-status-rules.ts`): an open attempt may
  end any way, a failed or expired one only becomes `succeeded`, and `succeeded` is final; a
  test tries every pair against the code. New rows are not checked (the code inserts
  `created`; test fixtures insert finished payments).
- **Webhooks:** `UNIQUE (provider, dedup_key)` on `payment_events`, so a duplicate webhook
  fails the insert and is skipped.
- **Refunds:** full refunds only in v1, so a partial unique index allows one refund per
  payment that is not `failed` (an order paid twice has two payments and may have two refunds,
  ADR 0022).
- **Fiscal receipts:** a `CHECK` that a sale receipt has `payment_id` and no `refund_id`, and
  a return receipt the opposite; the unique keys give one receipt per payment and per refund.
  A receipt recorded as issued by hand names who recorded it and stays `issued`, so nothing can
  put it back in the queue (#433).
- **Carts:** one cart per user (`UNIQUE (user_id)`), and a guest cart is found by the hash of
  its cookie token, never the token itself. A `CHECK` gives every cart exactly one owner, and
  only guest carts have an expiry. A cart stores quantities only: prices come from the catalog
  on every read, and stock is reserved at checkout, not in the cart (#159).
  After sign-in the storefront moves a guest cart into the customer's with
  `POST /me/cart/merge` (#161): lines add up to at most 99 each, every line is kept even past
  50, and the guest cart is deleted.
- **Catalog:** `sku` and slugs are unique among all rows, deleted ones included, so an old
  order's SKU never points to a different product. A changed slug is kept in
  `product_old_slugs` or `category_old_slugs`, so old links lead to the current address; whoever
  takes a former slug takes it over, so one is never both current and former (#626). An image's variant must belong to the same
  product (a two-column foreign key to `product_variants (id, product_id)`). Translatable JSONB
  columns must be objects with a non-empty `uk`. Variant attributes are a flat object such as
  `{ "size": "42" }`; which keys a category uses is defined with admin catalog management.
- **Audit log:** append-only. A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE` on
  `audit_log` (migration `0005`); `action` matches `<entity>.<verb>`; an actor with entries
  cannot be deleted (users are anonymized instead).
- **Deleted accounts (#597):** an administrator deletes a customer's account on request
  (`POST /admin/users/{id}/deletion`). The row stays with `deleted_at`, a placeholder name and an
  `@deleted.invalid` email; password, tokens, phone, sessions and cart go. Orders keep their own
  contacts, and discount uses and cash on delivery blocks stay. It is refused while an order has not
  ended or excess money has not been given back, guest orders with the account's verified email
  included (#613). The audit entry says who and when, not what was
  removed; `user.renamed` entries from a time as staff stay, because the log is append-only. Nothing
  is written to a deleted row or emailed to it.
- **Carrier directories:** `delivery_cities` and `pickup_points` hold every carrier's cities
  and pickup points (staffed branches and parcel lockers), with `UNIQUE (carrier,
  provider_ref)`, so orders and addresses use one `pickup_point_id` whatever the carrier. The
  nightly sync marks rows inactive instead of deleting them, so saved addresses and old
  orders keep their references.

## How modules communicate

### Placing an order

Checkout runs the steps that must succeed or fail together in one transaction, through
other modules' exported services:

```mermaid
sequenceDiagram
    participant C as Checkout
    participant Cart
    participant Cat as Catalog
    participant Inv as Inventory
    participant Ord as Orders
    participant Out as Outbox
    C->>Ord: find order by checkout key (a repeat answers it)
    C->>C: BEGIN
    C->>C: lock the checkout key, look it up again
    C->>Cart: lock the cart, read items
    C->>Cat: current prices, snapshots, availability
    Note over C: compute totals server-side
    C->>Ord: create order (pending_payment or confirmed)
    C->>Inv: reserve stock (rows locked FOR UPDATE)
    C->>Out: write order.placed
    C->>Cart: remove the ordered lines
    C->>C: COMMIT
```

`POST /store/checkout` (#167) needs an `Idempotency-Key`. Orders store a hash of the caller
(session user or guest cart) plus that key in `checkout_key` (unique), so a repeat returns the
first order and another caller never reaches it. A repeat gets the same guest token as the first
answer: the token is kept encrypted (AES-256-GCM, `ORDER_TOKEN_KEY`, bound to the checkout key,
naming its key) next to its hash, for a day; the hourly job `orders.clear_sealed_tokens` then
clears the copy, and a later repeat answers without a token. A token is never replaced, so the
one the guest holds keeps working (#198 L3, L12). To rotate the key, move the old value to
`ORDER_TOKEN_KEY_PREVIOUS` and remove it a day later. The same key with a different request (payment method, customer, locale)
answers 422 `idempotency_key_reused`, as Stripe does (#182 H3, H8). When the storefront gets that after
lost answers, it repeats the earlier requests as they were and opens the order one of them placed, saying
that later changes were not saved (#477 V9). An answer lost between the browser
and the storefront counts the same (#771): the browser keeps the form, the key and the request it sent.

Everything after the first key lookup runs in one transaction that locks the checkout key (an
advisory lock), looks the key up again, then locks the cart row and reads its lines, prices,
availability and stock. So a repeat sent while the first is still running waits and gets its
order, a second checkout from another tab waits and finds the cart emptied, and a cart edit or
a product taken off sale meanwhile is seen (#182 H1, H2; #185 J13). The catalog rows it reads are
locked `FOR SHARE` until it commits, so a staff edit of them waits for the order (#198 L15).
Checkout refuses a cart with short or off-sale lines (`cart_not_ready`) rather than changing it,
a phone may have at most 2 cash-on-delivery orders on their way (a per-phone advisory lock keeps
the count exact under concurrency), and a customer or guest cart at most 3 card orders waiting
for payment (`too_many_unpaid_orders`, counted under the cart lock; guest orders keep a hash of
their cart token for it, #182 H4). Orders by guests and by accounts without a confirmed email are
also limited to 30 an hour per IP (`order_limit`, ADR 0014, #423). A total larger than
a money column holds is refused with `order_too_large` (#182 H7). Fabric samples (ADR 0034) reserve no stock, an order takes at most 10
(`too_many_samples`), and an order of samples alone is paid by card only
(`cod_not_available_for_samples`), also when switching it to cash on delivery.

The ordered lines leave the cart inside that transaction, so the cart and the order never
disagree. Checkout creates no invoice: for a card order the customer (or the storefront for
them) then calls `POST /store/orders/{id}/payments`, which creates the invoice directly with
the chosen provider, because the customer is waiting for the payment link. A payment's outcome
comes only from the provider: a verified webhook or the reconciliation job's answer.

### Payment confirmation

The webhook handler verifies the signature, records the payment status and applies
`payment_succeeded` through the orders service, all in one transaction, then writes outbox
events and responds. It calls no other external service; the one exception is the provider's
own public key, fetched when the API starts and again, at most once a minute, when a
signature fails to verify (monobank rotates it). The signature is checked over the raw bytes
received, so the app keeps each request's raw body. Doing the order transition in the same
transaction, not through an event, keeps the window for a late payment as small as possible.
A succeeded payment never changes back from a later update. A `reversed` update settles the
payment's open refund (#255); one we did not ask for (a refund made in the merchant cabinet)
becomes a `manual` refund, already `succeeded`, logged for staff, and the order is left alone
(ADR 0022). If its webhook was lost, `payments.find_outside_refunds` (hourly) finds it by asking the
provider about paid payments of the last 30 days (#472).

A payment that succeeds when its order can no longer be paid (already paid, cancelled, or a
different amount) is recorded with `excess_reason`, and the order is left alone. A scheduled
reconciliation job (`payments.reconcile`, every 5 minutes) asks the provider about attempts
still open after 2 minutes, and about failed ones until 10 minutes after their page closed,
through the same code path, so a lost webhook only delays the result. A pass stops starting
checks after 60 seconds and the next continues where it stopped (#228). An attempt whose provider reference
never reached us is marked `failed` (`no_invoice`) once its `expires_at` has passed. Steps, status mapping and
duplicate checks are in [ADR 0019](adr/0019-payments.md).

### Cash on delivery

A COD order gets a `payments` row (`method = 'cod'`, `status = 'created'`) in the
transaction that places it, so every order has a payment record and every refund points to
one. The customer cannot collect a COD parcel without paying the carrier, so when shipping
reports the parcel delivered, payments marks the COD payment `succeeded`.

Not built: nothing tells the shop that Nova Poshta's transfer of the collected cash has arrived, so
`settled_at` stays empty for COD and no job looks for late transfers. Compare them with Nova
Poshta's statements by hand. The daily payout check covers card payments only.
This is a money question, not an order one: the order's status never waits for settlement,
just as it never waits for a card acquirer's payout.

### Reservation expiry

The expiry job (`orders.expire_unpaid`, every minute) finds card orders in `pending_payment`
whose `payment_due_at` has passed. For each it applies `reservation_expired` with
compare-and-set (ADR 0011) and, in the same transaction, calls inventory to release the
reservations. A payment webhook and the job therefore cannot both win: each locks the order
row before the machine decides, so whichever comes first changes the status, and the other
then finds a status its event is not allowed from (`not_allowed`) and changes nothing. The job lives in checkout, not
orders, because it also asks payments whether the customer is still paying: an order with an
attempt in `processing` (e.g. on the bank's 3-D Secure page) waits up to 15 more minutes
(#173). It takes the same per-order lock as starting a payment attempt.

### Customer cancel and switch to COD

Before an order ships, its customer (by session) or a guest with the order's token may cancel
it (`pending_payment` or `confirmed`) or, for an unpaid card order, switch it to cash on
delivery (#174). Checkout runs both, because each needs orders, inventory and payments in one
transaction:
- **Lock:** they take the per-order payment lock, like a new payment attempt and the expiry
  job.
- **A payment in progress:** an attempt in `processing` refuses the action with 409.
- **Unpaid attempts** are marked `failed`, and their invoices are removed after commit.
- **Cancel** releases the stock. Only card attempts are retired: a cancelled COD order's
  payment row stays `created`, as it is Nova Poshta's to settle and nothing is collected for
  a cancelled parcel (#182 H6).
- **Switch** keeps the reservation, creates the COD payment row, writes `order.confirmed`,
  and is held to checkout's COD limit. An order to a parcel locker cannot switch
  (`cod_not_available_at_locker`).

The order machine decides under the order's row lock. If a payment lands first, the cancel is
refused rather than becoming a refund request, and the switch is refused too. Repeating an
action that already happened answers the order as it is.

### Domain events

Each state change writes an outbox event in the same transaction. A relay in the worker moves
them to BullMQ, as one job per consumer in that consumer's module queue. Consumers are
idempotent and must not rely on events arriving in order ([ADR 0018](adr/0018-background-jobs-and-outbox.md)).

An event is defined in the module that produces it (`defineEvent('order.placed', schema)` in
`orders/orders.events.ts`) and written with `OutboxService.write(event, entry, tx)`, which
validates the payload. A consumer is a job handler that declares `consumes: orderPlaced`; the
relay routes each event to every handler that consumes it. Payloads carry IDs and small facts,
never personal data: consumers read the current state through the owning module's service
(#157). Published events are deleted after 7 days; unpublished ones never are. The hourly job
`notifications.send_late_emails` reads them again to build emails SES did not take (ADR 0023).
The records of emails (`email_messages`) are deleted after 90 days (`notifications.delete_old_emails`).

The consumers that run today are marked below. Event types
without a consumer are listed in `platform/outbox/events-without-consumer.ts`, and that list
must be empty before launch (ADR 0018, #184).

| Event | Producer | Consumers (the phase each comes in) |
|---|---|---|
| `order.placed` | orders | **today:** `notifications.order_placed` emails the confirmation (#263; a guest's carries the order link) |
| `order.confirmed` | orders (a card order switched to COD; one placed as COD has `order.placed` only) | **today:** `notifications.order_switched_to_cod` emails that nothing is due by card any more (#476) |
| `order.paid` | orders | **today:** `notifications.order_paid` emails "payment received" (#265) |
| `order.fulfilling` | orders | none planned yet |
| `order.cancelled` | orders | **today:** `notifications.order_cancelled` emails the customer (#265); `checkout.release_discount` gives its discount code back (#293) |
| `order.shipped` | orders | **today:** `notifications.order_shipped` emails the waybill number (#265) |
| `order.delivered`, `order.returned` | orders | none yet (Nova Poshta texts on arrival; returned goods are restocked by hand) |
| `order.completed` | orders | none yet; reports (Phase 6) and review requests later |
| `order.refund_pending` | orders | **today:** `payments.request_refund` creates the refund (#255); staff cancels release the reservation in the same transaction; returned goods are restocked by hand; `notifications.order_refund_pending` emails a cancellation (from `paid`/`fulfilling`), a received return (#265), or, for a parcel staff closed, that it was not delivered (#433) |
| `order.refunded` | orders | **today:** `notifications.order_refunded` emails the refunded amount (#265) |
| `payment.failed` | payments | **today:** `payments.remove_retired_invoice` removes a retired attempt's invoice (#228); no email about it (ADR 0023) |
| `payment.succeeded` | payments | **today:** `fiscalization.issue_sale_receipt` issues the Checkbox sale receipt for card payments (#259; COD skipped); excess payments write `payment.excess` instead |
| `payment.expired` | payments | none planned yet |
| `payment.excess` | payments | **today:** `payments.refund_excess` creates its refund (#257); `notifications.payment_excess` tells the customer it goes back and why (#433); `notifications.alert_excess_payment` alerts staff (#265) |
| `refund.requested` | payments (card refunds) | **today:** `payments.refund` sends it to the provider (#255) |
| `refund.failed` | payments (written with the refund's `failed`) | **today:** `notifications.alert_refund_failed` alerts staff (#265) |
| `refund.returned_to_card` | payments (money back on the card while a bank transfer waits, or after it was recorded) | **today:** `notifications.alert_returned_to_card` alerts staff (#484) |
| `refund.waiting_for_income` | payments (LiqPay pays a refund out of later payments; again, `overdue`, after 14 days without its confirmation) | **today:** `notifications.alert_refund_waiting` alerts staff (#472) |
| `fiscal_receipt.failed` | fiscalization (written with the receipt's `failed`) | **today:** `notifications.alert_fiscal_receipt_failed` alerts staff (#265) |
| `fiscal_receipt.overdue` | fiscalization (every morning, while receipts are missing) | **today:** `notifications.alert_fiscal_receipts_overdue` sends staff one alert for all of them (#472) |
| `job.failed` | platform (the worker, when a job runs out of retries; not for `notifications`) | **today:** `notifications.alert_job_failed` alerts staff, at most once per job type per hour (#295); not for card receipt jobs, which `fiscal_receipt.overdue` covers, nor for `shipping.create_waybill`, which `shipment.failed` covers |
| `payment.partly_refunded` | payments | **today:** `notifications.alert_partly_refunded` alerts staff to a part of a payment returned in the cabinet, which the shop does not record (#472 T13) |
| `payment.payout_mismatch` | payments (the daily payout check, 06:00 Kyiv) | **today:** `notifications.alert_payout_mismatch` alerts staff (#297) |
| `refund.succeeded` | payments | **today:** `fiscalization.issue_return_receipt` issues the Checkbox return receipt (#261; none for refunds of payments without a sale receipt); `notifications.alert_manual_refund` alerts staff to a `manual` one (#265). The order's `refund_completed` is applied in the same transaction, not from this event (ADR 0022, amendment #255) |
| `user.verification_requested` | users (registration, `POST /me/email-verification`) | **today:** `notifications.email_verification` makes a fresh token and emails the link (#267) |
| `user.password_reset_requested` | users (`POST /auth/password-reset/request`, only for an existing account; a second factor reset, which also ends the password, #575) | **today:** `notifications.password_reset` makes a fresh token and emails the reset link (ADR 0012 amendment) |
| `user.password_changed` | users (`POST /me/password`, `POST /auth/password-reset/confirm`) | **today:** `notifications.password_changed` emails the person that it happened and what to do if it was not them (#588) |
| `user.second_factor_changed` | users (every `second_factor.*` audit entry: turned on, moved to another phone, reset, a recovery code used, new recovery codes) | **today:** `notifications.second_factor_changed` emails the person what changed and what to do if it was not them (#473) |
| `user.second_factor_limit_reached` | users (5 wrong second-factor codes on a staff account in 15 minutes) | **today:** `notifications.alert_second_factor_limit` alerts staff, naming the colleague's email address (#477) |
| `user.staff_password_guessed` | users (50 wrong passwords on a staff account in an hour, from all addresses together) | **today:** `notifications.alert_staff_password_guessing` alerts staff, naming the colleague's email address (#678) |
| `shipment.failed` | shipping (Nova Poshta refused a waybill for a job, or did not answer for 24 hours) | **today:** `notifications.alert_shipment_failed` alerts staff (#470) |
| `shipment.accepted`, `shipment.arrived`, `shipment.delivered`, `shipment.returning`, `shipment.returned`, `shipment.lost` | shipping (tracking, #253; `shipment.returned` also when staff close a parcel, #433) | **today:** `fiscalization.drop_cod_draft_returned` drops a COD receipt draft on `shipment.returned` (#303); `notifications.alert_parcel_lost` alerts staff to `shipment.lost` (#433). None for the others. The tracking job itself moves the order (`parcel_accepted`, `parcel_delivered`, `parcel_returned`), consumes the reservation and marks a COD payment collected, in the same transaction |
| `shipment.tracking_stopped` | shipping (tracking gave up: 60 days, or the waybill is gone at Nova Poshta) | **today:** `notifications.alert_tracking_stopped` alerts staff (#433) |
| `support.message_received` | support (the contact form) | **today:** `notifications.email_support_message` emails the message to the support address (#695) |
| `support.request_received` | support (anything new that waits for staff) | **today:** `notifications.alert_support_request` tells the staff's Telegram group (#820, ADR 0057) |
| `support.requests_waiting` | support (every minute in opening hours: requests nobody took within ten minutes, each once) | **today:** `notifications.alert_support_waiting` reminds the group; `notifications.email_support_waiting` emails the support address (#820) |

The exact list grows with the phases that build each consumer.
