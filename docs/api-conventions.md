# API conventions

How every HTTP route in `apps/api` takes input, returns data, and reports errors. Shapes
live in `packages/contracts`; every route is listed in `packages/contracts/src/openapi.ts`.

## Validating input

Each part of a request is parsed with a contract schema by a parameter decorator from
`src/http/validation.ts`:

```ts
@Get(':id')
@ResponseSchema(productDetailSchema)
get(@ValidParams(idParamsSchema) params: IdParams): Promise<ProductDetail> { ... }
```

- `@ValidBody(schema)`, `@ValidQuery(schema)`, `@ValidParams(schema)`. The handler receives
  the parsed value, with conversions and defaults applied. Annotate the parameter with the
  schema's output type; Nest cannot check that it matches.
- Request schemas use `z.strictObject`, so unknown fields are rejected, not ignored. This
  catches client typos and stops mass assignment (e.g. a `role` or `price` field).
  The one exception is provider webhooks (#171): the provider adds fields without notice,
  and refusing its signed update would lose a payment. Their schemas require only what the
  handler uses, which picks fields by name; `route-markers.spec.ts` lists each such route.
- Query strings arrive as text: query schemas convert them (`queryInteger` for whole
  numbers, see Errors).
- IDs in requests use `uuidInputSchema` (path parameters through `idParamsSchema`), which
  lower-cases them: UUIDs are case-insensitive, and code compares them as text (#105).

## Namespaces

- `/admin/...`: staff, every language, drafts and stock counts, permission-checked.
- `/store/...`: the storefront's API, public and rate-limited per IP. Catalog reads (#80):
  only active products in categories that exist; text in one language (`?locale=uk|en`,
  falling back to Ukrainian); stock only as `inStock`, never counts; search with `q` on
  `GET /store/products` (#82). One deliberate exception (#182 H9): adding to the cart is
  refused with `insufficient_stock` above what is available, so a few requests can find the
  exact count up to 99. Accepted, because shops commonly show "only N left" anyway. Also the guest cart, checkout, guest orders and starting a
  payment (Phase 3), where a guest proves access with a token (below). Customer-facing page
  URLs are the storefront's (Phase 5); they never show these paths.
- `/webhooks/...`: payment providers only (`/webhooks/monobank`, `/webhooks/liqpay`). No
  session; each request is trusted only once its signature over the raw body verifies, and
  refused with 401 otherwise (ADR 0019).
- `/health/...`: probes, no session. `/health/status` is for an outside uptime service: 503 when somebody
  has to look (`docs/runbooks/status-page.md`).
- `/auth/...`, `/me/...`: accounts and the signed-in user (ADR 0012).

## Access

Every route says who may call it, on the method or the controller (ADR 0013, deny by
default):

- `@Public()`: anyone. A session, if sent, is still resolved.
- A bearer token that is sent but no longer valid (expired, revoked, unknown) answers 401
  `session_expired` with `WWW-Authenticate: Bearer error="invalid_token"` on **every** route,
  public ones included (RFC 6750, #185 J8): treating it as a guest would show a signed-in
  customer an empty cart and 404 on their own orders. Clients clear the session and repeat the
  request without it. No token at all is a guest. Login and register ignore a stale token
  (`@IgnoresStaleSession()`), so a client still holding one can sign in again.
- `@Authenticated()`: a valid session (`Authorization: Bearer <token>`, ADR 0012); otherwise
  401 `unauthenticated` with `WWW-Authenticate: Bearer`. Handlers read the user with
  `@CurrentUser()`, the session with `@CurrentSessionId()`, and everything the guard knows
  (its expiry as this request left it, the second factor) with `@CurrentAuth()`.
- `@RequirePermission('users:manage')`: a session whose role grants the permission
  (`src/users/permissions.ts`); otherwise 401 without a session, 403 `forbidden` without the
  permission, 403 `second_factor_setup_required` when the account has no second factor yet, and 403
  `second_factor_required` when this session has not passed it (ADR 0037). Guards check permissions, never roles. Add a permission in the PR whose route
  first checks it, and decide there which roles get it.
- Staff-only routes live under `/admin/...`.
- A route without a marker answers 500, and `test/route-markers.spec.ts` fails on it.
- **Fields that depend on who asks** (the contract leaves out what a role may not see, so the answer
  cannot carry it by mistake):
  - today's sales in the admin overview are `null` without `reports:read`; the reports need it as well;
  - `AdminUser` has no phone and no patronymic: managing accounts does not need them. The contacts
    of an order are in the order, for `orders:read`;
  - nobody sets their own role, and an email cannot be changed. `PATCH /me` refuses unknown fields.
- Ownership ("a customer reads only their own orders") is checked in the service with the
  current user's ID, not by a marker.

## Guest tokens and idempotency keys

- **`X-Cart-Token`:** a guest cart's token, answered once as `cartToken` when the cart is
  created. Sent on every guest cart call and on checkout. Signed-in customers use `/me/cart`
  and need none.
- **`X-Order-Token`:** a guest order's token, answered as `accessToken` by checkout (a repeat
  of the same checkout answers it again for a day). `GET /store/orders/{id}` takes only the
  token; signed-in customers read their orders at `/me/orders/{id}`. Cancel, switch to COD
  and starting a payment take the token or the customer's session.
- Both tokens are 43 characters of base64url (`secretTokenSchema`). The API stores only their
  hash. A malformed token counts as none, never as an error: the same answer as without it.
- **`Idempotency-Key`:** required on `POST /store/checkout` and
  `POST /store/orders/{id}/payments` (8 to 128 letters, digits, `-` and `_`; otherwise 400).
  The key is scoped to its caller (checkout) or its order (payments). A repeat answers the
  first result instead of acting again. The same key with a different request answers 422
  `idempotency_key_reused`, as Stripe does. A new attempt after a failure needs a new key.

## Responses

- Every route has `@ResponseSchema(schema)`. The response is parsed through it, so fields
  the contract does not list (a password hash, an internal column) never leave the API.
  Response schemas use `z.object`, which strips unknown keys.
- A route without `@ResponseSchema` answers 500 instead of sending unchecked data, and a
  response that breaks its own schema is a server bug (500, logged).

## Errors

Every error is RFC 9457 Problem Details (`application/problem+json`), produced by the global
filter in `src/http/problem-details.filter.ts`:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "code": "validation_error",
  "detail": "The request has invalid fields; see errors.",
  "instance": "/products",
  "requestId": "4f1c...",
  "errors": [
    { "in": "body", "pointer": "/variants/0/price/amount", "code": "too_small", "detail": "..." }
  ]
}
```

- `code` is the stable, machine-readable identifier (snake_case). Clients branch on it and
  translate it; `title` and `detail` are English and for people. `type` stays `about:blank`
  until the shop has a domain for problem type URIs; `code` remains alongside them then.
- Throw `ProblemException(status, { code, detail, extensions })` for a deliberate error,
  e.g. `409` with `code: 'out_of_stock'`. Without a `code`, the status phrase is used
  (`not_found`, `conflict`).
- Every input validation failure is `400` with `code: 'validation_error'` and `errors[]`:
  `in` (`body`, `query`, `params`), `pointer` (RFC 6901 JSON Pointer into that part),
  `code` (Zod's issue code, or one of the API's own such as `invalid_phone`) and `detail`. A body that is not JSON at all (malformed or
  empty) is refused before validation: 400 `bad_request`, with a `detail` but no `errors[]`.
- Whole numbers in a query string (`limit`, prices, `version`) are plain digits only
  (`queryInteger` in `packages/contracts`): `0x10`, `1e1`, padded or empty values are
  refused, not converted (#102).
- Names and single-line texts refuse control and invisible formatting characters (NUL,
  escapes, zero-width spaces, right-to-left overrides); long texts keep line breaks, tabs and
  the zero-width joiner. Use `lineTextSchema` / `longTextSchema` from `packages/contracts`
  for new text fields (#128).
- A first, last or paternal name with anything but letters, apostrophes, hyphens and spaces is
  `custom` at its field, at `POST /auth/register` and, when it changed, at `PATCH /me` (#476).
- A NUL character anywhere in a body, a query or a path is refused before the schema, with the
  field code `nul_character`: Postgres stores none, so it would be a 500 (#425 N6). Half of a
  character (a lone UTF-16 surrogate, e.g. an emoji cut in two) is `broken_character` (#581). The check is
  in `ZodValidationPipe`, so every route has it; only a provider's signed webhook body
  (`@SignedBody`) is exempt.
- A time a client sends uses `timeInputSchema`: Postgres has no year 0000, so it would be a 500
  (#581).
- A rule across fields is reported at the field to fix, with Zod's `custom` code: e.g.
  `minPrice` above `maxPrice` on `GET /store/products` (#128), or a fabric's `minQuantity` that is
  not a multiple of its `quantityStep` (#425 N9).
- Rules checked by a service are reported the same way, as a field error with its own
  `code`: `incorrect_password` (wrong current password on `POST /me/password`),
  `password_unchanged` (its new password is the current one) and `password_breached` (the
  password is among the most used ones or in Have I Been Pwned's list). A wrong value the user
  typed is a 400 field error, not a 401 or 403: the user is signed in and allowed to act.
- Another user's resource answers 404, like an unknown one, so its existence is not
  revealed (ADR 0013).
- Database busy: a query that waits for a lock longer than 5 s or runs longer than 10 s
  (the pool's `lock_timeout` and `statement_timeout`), or that Postgres ends to break a deadlock
  (#484), answers `503` with `code: database_busy` and `Retry-After`, and is logged as a warning (#105).
- Too many requests: `429` with `code: rate_limited` and `Retry-After` (seconds). Only the hourly
  limit of orders without a confirmed email has its own code, `order_limit` (#423). The limits
  and where they apply are in ADR 0014. A service limits an action with `RateLimiter`
  (`src/http/rate-limit/`): `consume()` counts an attempt before it runs and refuses it over
  the limit. To limit only failures, call `release()` when the attempt does not fail; never
  check first and count afterwards, which lets parallel attempts through (ADR 0016). Key
  per-client limits with `clientKey(ip)`, which counts IPv6 clients by their /64 (ADR 0017). `request.ip`
  is the browser's address: the Next.js servers forward it, and the API believes it only from
  the `TRUST_PROXY` ranges (ADR 0024).
- Errors Fastify answers before routing (a malformed URL) are Problem Details too, with the
  request ID (400 `bad_request`). So are its refusals of a body: 413 `payload_too_large` and
  415 `unsupported_media_type`, documented on every operation with a body (#185 J15).
- 400 or 409 for a refused request: **400** when what the request asks for cannot be done as
  asked (`cart_empty`, `zero_total`, `order_too_large`, `cod_not_available_at_locker`,
  `cod_not_available_for_samples` at checkout (both 409 when switching an order),
  `order_too_valuable_for_locker`, `parcel_too_large_for_locker`, `carrier_refused`,
  `invalid_verification_token`, `invalid_password_reset_token`, `invalid_stop_token`, the cart's line and quantity
  limits (`cart_limit`), and a fabric length off its minimum or step (`invalid_quantity`)); **403** `verification_for_other_account` for a confirmation link opened in another
  account;
  **409** when the stored state changed or holds it back (`cart_not_ready`, `in_stock`,
  `insufficient_stock`, `price_changed`, `pickup_point_unavailable`, `cod_limit`,
  `too_many_samples`,
  `too_many_unpaid_orders`, `card_payments_unavailable`, `cod_unavailable`, `cod_block_exists`, `payment_in_progress`, `order_not_fulfillable`,
  `order_not_cancellable`, `return_period_ended`, `order_not_returnable`, `order_not_completed`,
  `refund_not_refused`, `refund_not_recordable`, `refund_recorded_differently`,
  `receipt_not_recordable`, `receipt_recorded_differently`, `fiscal_code_taken`, `order_not_ready_for_shipment`,
  `order_without_pickup_point`, `shipment_exists`, `shipment_busy`, `waybill_not_deletable`,
  `waybill_not_printable` (with `orderIds`),
  `stale_version`, `too_many_products` (with `limit`), `details_template_taken`, `email_not_verified`, `email_already_verified`, `discount_code_taken`,
  `discount_code_used`, `invalid_discount_window`, the discount code refusals
  `discount_code_invalid`, `discount_code_expired`,
  `discount_code_minimum`, `discount_code_exhausted`, `discount_code_already_used`,
  `discount_code_not_applicable`). 503 `start_texts_unavailable` when a page nobody
  has edited yet is opened and the storefront does not give its texts (ADR 0053). 503 `carrier_unavailable` when a call staff wait for (deleting or printing a waybill)
  gets no answer from the carrier. A 409 from checkout may name the lines (`variantIds`, `CartProblem`).
- The OpenAPI document (`packages/contracts/src/openapi.ts`) lists 429 and 503 with
  `Retry-After` on every operation but the health probes, 413 and 415 on every operation with
  a body, types every 400 as a
  `ValidationProblem` or plain Problem Details, and marks every request body required. These
  are added in one place (`withSharedResponses`), so a new route cannot miss them (#128).
- Extensions cannot set the standard members (`type`, `title`, `status`, `code`,
  `instance`, `detail`, `requestId`); the filter drops them.
- Every response carries `X-Request-Id`. The API always generates it and ignores one it is sent:
  a load balancer passes on whatever a client chose (#100, #625).
- Request log lines carry the path without its query string (which can hold an email or
  search terms) and only the headers `user-agent`, `content-type`, `content-length` and
  `host` (`src/logging/request-serializer.ts`).
- A 401, 403 or 429 also logs `Request refused` with the problem's `code`, never its `detail`. The
  first refusal of a rate limit's window logs which `limit` it was, never whose (#588).
- Server errors (5xx) never include a `detail` or internal messages; the request ID links
  the response to the logs. Logged errors go through `src/logging/error-serializer.ts`
  (every pino logger in the app, and `create-admin`): a failed query keeps its SQL and the
  Postgres `code`, `constraint`, `table` and `column`, but never the values it was sent or
  Postgres's `detail`, which can quote emails and password hashes. Log errors as
  `{ err: error }` so they pass through it.

## Editing: optimistic concurrency

Staff-edited rows (categories, products, variants, product images) carry a `version` (#72):

- Every response includes `version`. An edit (`PATCH`) or delete sends the version it was
  based on (`DELETE …?version=N`); the row is locked, and a different current version answers
  409 `stale_version` with `currentVersion`, so two people never silently overwrite each
  other. The admin app reloads and shows the newer data.
- `PATCH` bodies hold only the fields to change. Omitted means unchanged; `null` clears an
  optional field (e.g. `parentId: null` moves a category to the top level). An edit that
  changes nothing returns the row as it is: no new version, no audit entry.
- A successful edit increments `version` and is audited with the changed fields.
- `POST /admin/products/bulk` (ADR 0051) checks versions product by product and answers 200 with an
  `outcome` for each, `stale_version` among them; the others are saved.

Stock has a `version` of its own (`stock.version`, not the variant's), because orders and parcels
change it too (#77). Every change raises it, so a count is refused with 409 `stock_changed` and
`currentVersion` even when the numbers are the same again. What it sets is `available`, the goods
free to sell: the API adds the reserved ones itself (#484 W1).

## File uploads

Files go straight from the browser to storage, never through the API (ADR 0015, #84), the
way Shopify's staged uploads work:

1. Ask for a form (`POST …/uploads` with the file's type). The server picks the key; the
   form's signed policy fixes the type, the size limit, the key and a 10-minute expiry, and
   storage enforces them.
2. `POST` the file to the form's `url` as `multipart/form-data`: every field of `fields`
   first, then the file as the last field, named `file`.
3. Confirm with the `key`. The API checks the stored file (size, type, and that its first
   bytes match the type) and only then records it; a file that fails is deleted (400
   `not_an_image`).

Storage is called outside database transactions. When it does not answer, the API returns
503 `storage_unavailable` with `Retry-After`, and nothing is saved.

## Auditing

Record who changed what with `AuditService.record(entry, context, tx)` from
`src/platform/audit/`, passing the same transaction as the change, so both are committed
together or not at all (#67).

- **Audit:** changes by staff or the system to business data (roles, products, prices,
  stock, orders, refunds), and account-security actions done to a user by someone else
  (an admin changing their role or signing them out), and every change to a staff member's
  second factor or name, their own included (ADR 0037; orders' histories show the name they have
  now, #477).
- **Do not audit:** logins and failed logins (structured logs and rate limits cover them),
  or customers' own actions on their account.
- **Refused privileged attempts** are warnings in the structured log, not audit rows, since
  nothing changed (#145): the guard logs every 403 `forbidden` with user ID, role, permission
  and route pattern; admin actions log their refusal with actor, target and reason.
- `action` is `<entity>.<verb>` (`user.role_changed`); `changes` lists only the changed
  fields as `{ field: { from, to } }`. Never secrets (the service throws on keys like
  `password` or `token`); mask full personal data such as emails.
- `context` is passed explicitly from the controller: `{ actorId, requestId }`, with
  `actorId: null` and a job reference for background work.

## Lists

- Query: `limit` (1–100, default 20) and an opaque `cursor`; filters `.extend()`
  `paginationQuerySchema`.
- Response: `paginatedSchema(item)`, i.e. `{ items, nextCursor }`, with `nextCursor: null`
  on the last page. There is no total count: counting every match on every page is slow
  on large tables.
- Keyset pagination: the cursor is the last row's sort keys, encoded with `encodeCursor()`
  and read back with `decodeCursor(cursor, schema)`, which answers 400 at `/cursor` when it
  is invalid. Cursors are not signed; a changed cursor only selects a different page.
- `GET /store/products` lists what is in stock first and what is sold out last, each part in the
  chosen sort (#779), and its cursor says in which part the page ended. Each part is a query of its
  own: one query sorted by stock was six times slower on 20,000 products. Only `relevance` keeps
  the best match first, sold out or not. A product that sells out between two pages comes again in
  the second part, so a client that adds pages to a list leaves out what it already shows.
- One exception, a picker rather than a list: `GET /store/delivery/cities` answers `{ items }`
  with `limit` (1–20, default 10) and no cursor, ordered by how many pickup points a city has
  (#243). A customer types more letters instead of asking for page 2.

## Search

Storefront search (`q` on `GET /store/products`, `searchTerms` in
`src/catalog/store-catalog.service.ts`):

- Query words come from Postgres's own parser over the unaccented query, the same way the
  stored text is split, so `1.5` or a URL stays one word. Each word is quoted and matched as a
  prefix; never build a `tsquery` by joining strings, which lets characters in the query
  become operators (#107).
- Candidates come from separate lookups combined with `UNION`, each served by an index:
  full text (`search_vector`), typos (trigram on `search_name`, queries of 3+ letters and
  digits) and SKU prefixes (`lower(sku)`, live variants). An `OR` across them makes Postgres
  read every product. `test/catalog/search-plan.int.spec.ts` checks the plan.
