# Security review, December 2026

The API, the storefront and the admin checked against the
[OWASP Application Security Verification Standard 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0)
(#585): level 1 everywhere, and level 2 for business logic, sign-in, sessions, authorization,
cryptography, data protection and logging. 148 points, with the standard's own numbers.

| Result | Points | Meaning |
|---|---|---|
| Met | 91 | Already so |
| Fixed | 22 | Changed by the pull request or issue named in the row |
| Accepted | 5 | Known, with the reason |
| Does not apply | 23 | The shop has no such thing, such as SMS codes or OAuth |
| Phase 8 | 7 | Needs the AWS setup (#589) |

**How it was done:** three independent reviews of the code at `77690512`, each finding then checked
again, and the more serious ones reproduced on a throwaway shop. Most points were judged by
reading the code and its tests, not by attacking a running shop. It is a review by the project
itself, not an audit by an outside company.

**When to repeat it:** before the first real customer, together with the points of phase 8, and after
a large change to sign-in, payments or personal data.

Paths that start with a module's name (`users/`, `payments/`) are in `apps/api/src`.

## Found outside the standard's list, and fixed

- Unknown product addresses used up a limit that all visitors share (#587).
- Nobody was told when their password changed (#592).
- Product photos kept hidden data such as the place where they were taken (#604).

## Left for phase 8

Besides the points marked "phase 8" below:

- load balancer and CDN logs without query strings;
- encrypted, password-protected connections to Postgres and Redis;
- a firewall rule for guessing spread over many addresses;
- `nosniff` and HTTPS-only headers on the image address, and upload rules for the admin's address only;
- resized photos without hidden data; the CDN forgets its copies after `clean-photos`;
- `Cache-Control: no-store` on the API's private answers if a CDN is ever put in front of it.

## V1 Encoding and injection

| Point | Result | Why |
|---|---|---|
| V1.2.1 | Met | React escapes page text; every value in an email goes through `escapeHtml` (`apps/api/src/notifications/templates/format.ts`); seller details are escaped after the Markdown (`apps/storefront/src/legal/legal-text.ts`, `renderLegalText`) |
| V1.2.2 | Met | Links the API returns are http(s) only (`packages/contracts/src/common/text.ts`, `payments/payments.ts`); queries use `URLSearchParams`; `next` is checked (`packages/next-session/src/next-path.ts`); the helper's links only lead to admin pages (`apps/admin/src/assistant/answer-blocks.ts`) |
| V1.2.3 | Met | JSON-LD escapes `<`, `>`, `&` (`apps/storefront/src/product/product-json-ld.ts`); the only other raw HTML is our own legal Markdown (`legal/legal-page.tsx`) |
| V1.2.4 | Met | Drizzle bound parameters throughout; every `sql.raw` holds constants (`catalog/store-catalog.service.ts`, `database/columns.ts`, `shipping/directory-sync.job.ts`); `LIKE` and `tsquery` input is escaped (`catalog/search.ts`) |
| V1.2.5 | Met | No `child_process` in `apps/*/src` or `packages/*/src`; only local developer scripts use it |
| V1.3.1 | Does not apply | No rich-text editor and no HTML input; descriptions are shown as text (`apps/storefront/src/product/expandable-text.tsx`) |
| V1.3.2 | Met | No `eval` or `new Function`; Redis `eval` runs fixed scripts with arguments passed apart (`http/rate-limit/rate-limiter.ts`) |
| V1.5.1 | Does not apply | The apps parse no XML from outside; only the AWS SDK reads S3's own answers |

## V2 Business logic

| Point | Result | Why |
|---|---|---|
| V2.1.1 | Met | docs/api-conventions.md describes the rules; the shapes themselves are the Zod contracts published as OpenAPI (packages/contracts/src/openapi.ts) |
| V2.1.2 | Met | Combined rules are written down: discount window and limits (docs/adr/0026), length steps (docs/adr/0032), idempotency key with a different request (docs/architecture.md) |
| V2.1.3 | Met | Per-IP, per-user and per-email limits in the table of docs/adr/0014; unpaid card and COD limits explained there too |
| V2.2.1 | Met | Strict schemas, unknown fields refused (packages/contracts/src/checkout/checkout.ts; http/validation.ts) |
| V2.2.2 | Met | Every route validates in the API; prices and totals are the API's own (checkout/checkout.service.ts compares the shown total, never charges it; test checkout.int.spec.ts) |
| V2.2.3 | Met | Shown total against computed total (checkout/checkout.service.ts); amount and currency of a payment against ours (payments/payments.service.ts) |
| V2.3.1 | Met | One transition table (orders/order-state-machine.ts), also enforced by triggers (apps/api/migrations/0015 and 0051) |
| V2.3.2 | Met | 3 unpaid card orders, 2 COD per phone, 10 payment attempts (checkout/checkout.service.ts; payments/payments.service.ts), rate limits as in ADR 0014 (http/rate-limit/policies.ts; test rate-limit-adr-sync.spec.ts) |
| V2.3.3 | Met | Order, stock, discount and outbox event in one transaction (checkout/checkout.service.ts); webhook effect in one transaction (payments/payments.service.ts) |
| V2.3.4 | Met | Stock rows `FOR UPDATE` (inventory/inventory.service.ts), discount row (checkout/discounts.service.ts), per-order payment lock (payments/payments.service.ts); tests reservations.int.spec.ts, discount-checkout.int.spec.ts, refunds.int.spec.ts |
| V2.4.1 | Met | 600 a minute per IP for everything (app.factory.ts) plus tighter limits per costly action (policies.ts). Most are off while Redis is down, a documented choice (ADR 0014); the limits kept in Postgres still hold |

## V3 Browser security

| Point | Result | Why |
|---|---|---|
| V3.2.1 | Met | API: CSP `default-src 'none'` and nosniff (`apps/api/src/http/security-headers.ts`); both sites: nosniff on every path (`next.config.ts`); the printed PDF must start with `%PDF-` (`nova-poshta.provider.ts`). Phase 8: nosniff on CloudFront's images (ADR 0015) |
| V3.2.2 | Met | Text is rendered through React; no `innerHTML`; the helper's answer becomes text and checked links, never HTML (`answer-blocks.ts`) |
| V3.3.1 | Fixed | Every cookie has the `__Host-` prefix (#606) |
| V3.4.1 | Met | Two years with subdomains on both sites (`apps/storefront/next.config.ts`, `apps/admin/next.config.ts`), one year on the API, framework errors included (`security-headers.ts`). Phase 8: the image host |
| V3.4.2 | Met | No CORS header is sent anywhere; a search for `enableCors` and `Access-Control-` finds nothing. The bucket's rule for uploads comes in phase 8 |
| V3.5.1 | Met | Server actions: Next.js 16.4.6 compares `Origin` with the host (`next/dist/server/app-render/action-handler.js`) and no extra origins are allowed; the POST route handlers call `assertSameOrigin` (`apps/admin/src/assistant/ask-assistant.ts`), which refuses a missing `Origin` |
| V3.5.2 | Met | Nothing relies on preflight: `Origin` is checked whatever the content type, and the API takes bearer tokens, never cookies |
| V3.5.3 | Met | All GET route handlers only read. Printing waybills only remembers the format in a cookie. Email links act through a POST after the page opens |

## V4 API

| Point | Result | Why |
|---|---|---|
| V4.1.1 | Met | JSON, `problem+json` (`problem-details.filter.ts`), `application/pdf`, and NDJSON with charset (`ask-assistant.ts`) each match their content |
| V4.4.1 | Does not apply | No WebSocket; only the development server has one |

## V5 Files

| Point | Result | Why |
|---|---|---|
| V5.2.1 | Met | Storage enforces 1 byte to 10 MiB in the signed form (`s3-object-storage.ts`) and the API checks the copy again (`image-uploads.service.ts`). Our servers decode no images |
| V5.2.2 | Met | Only JPEG, PNG and WebP; the server picks the extension, the type is signed, the first bytes are checked on a copy no form can overwrite (`image-uploads.service.ts`, `images.ts`). SVG is refused |
| V5.3.1 | Met | Files go to object storage, which runs nothing |
| V5.3.2 | Met | Keys are server-made UUIDs and matched by a strict pattern (`packages/contracts/src/catalog/admin-images.ts`); legal texts come from a fixed list; no user-given address is ever fetched |

## V6 Sign-in

| Point | Result | Why |
|---|---|---|
| V6.1.1 | Met | ADRs 0012, 0014, 0016 and 0024 describe the limits; limits count per email+IP so a stranger cannot lock an account from elsewhere: `apps/api/src/http/rate-limit/policies.ts` |
| V6.1.2 | Fixed | Words of this shop are in `apps/api/src/users/weak-passwords.ts`, described in ADR 0012 (#595) |
| V6.1.3 | Met | ADR 0037 describes sign-in on the storefront and the admin, and what a password-only staff session may do |
| V6.2.1 | Met | Minimum 8: `packages/contracts/src/users/users.ts` |
| V6.2.2 | Met | `POST /me/password`: `apps/api/src/users/account.controller.ts` |
| V6.2.3 | Met | Current password verified first: `apps/api/src/users/auth.service.ts` |
| V6.2.4 | Fixed | Built-in list of the 5,000 most used passwords, checked before Have I Been Pwned (#595) |
| V6.2.5 | Met | Length rules only: `packages/contracts/src/users/users.ts` |
| V6.2.6 | Met | `apps/storefront/src/account/auth-forms.tsx`; `apps/admin/src/staff/login-form.tsx` |
| V6.2.7 | Met | `autocomplete` set (`login-form.tsx`, `auth-forms.tsx`); no code that blocks pasting found |
| V6.2.8 | Met | No truncation or case change on the server; only NFKC normalisation, applied alike when setting and checking: `apps/api/src/users/password.ts` |
| V6.2.9 | Met | Up to 128: `packages/contracts/src/users/users.ts` |
| V6.2.10 | Met | No password expiry exists in `apps/api/src/users/auth.service.ts` or the users table |
| V6.2.11 | Fixed | New passwords are compared with the words of this shop (#595) |
| V6.2.12 | Met | Have I Been Pwned at sign-up, change and reset; while it does not answer, the built-in list still applies (ADR 0012) |
| V6.3.1 | Met | 10 failures in 15 minutes per email and IP, 100 per IP, in memory without Redis; staff have a second factor and a warning across IPs (ADR 0014) |
| V6.3.2 | Met | Accounts are inserted only by sign-up and `create-admin`, which asks for the password: `apps/api/src/users/auth.service.ts`, `apps/api/src/users/admin-bootstrap.ts` |
| V6.3.3 | Accepted | Required on every staff route. Customers have a password only (ADR 0037) |
| V6.3.4 | Fixed | Staff enter their code in the storefront too before they change the password or end sessions (#595) |
| V6.4.1 | Met | Reset token 256 bits, 1 hour, one use: `apps/api/src/users/password-reset.service.ts`; no initial passwords are issued |
| V6.4.2 | Met | No hints or secret questions in the contracts or forms |
| V6.4.3 | Met | A reset sets the password and ends sessions, and gives no session; staff still need the code: `apps/api/src/users/auth.service.ts` |
| V6.4.4 | Met | Another admin resets it, identity check in the runbook, old password and sessions end too: `apps/api/src/users/second-factor-reset.ts`, `docs/runbooks/staff-second-factor.md` |
| V6.5.1 | Met | `lastUsedStep` and `usedAt` under a row lock: `apps/api/src/users/second-factor.service.ts`; test `second-factor.int.spec.ts` |
| V6.5.2 | Fixed | New recovery codes have 140 random bits; earlier ones had 80 and still work (#606) |
| V6.5.3 | Met | `randomBytes`: `apps/api/src/users/second-factor.service.ts`, `apps/api/src/users/recovery-codes.ts` |
| V6.5.4 | Met | 140 random bits: `apps/api/src/users/recovery-codes.ts` (#606) |
| V6.5.5 | Accepted | One 30-second step either side is accepted, for phone clocks that are off; each code works once, 5 wrong ones in 15 minutes (ADR 0037) |
| V6.6.1 | Does not apply | No SMS or phone codes |
| V6.6.2 | Does not apply | No out-of-band sign-in; email links serve recovery and verification only |
| V6.6.3 | Does not apply | As above |
| V6.8.1 | Does not apply | No identity provider |
| V6.8.2 | Does not apply | No identity provider |
| V6.8.3 | Does not apply | No SAML |
| V6.8.4 | Does not apply | No identity provider |

## V7 Sessions

| Point | Result | Why |
|---|---|---|
| V7.1.1 | Fixed | ADR 0012 gives the limits and why customers have no absolute one (#585) |
| V7.1.2 | Fixed | ADR 0012: sessions at once are not limited, and why (#585) |
| V7.1.3 | Does not apply | No single sign-on |
| V7.2.1 | Met | The API checks each token in Postgres: `apps/api/src/users/session.store.ts` |
| V7.2.2 | Met | A new token per session: `apps/api/src/users/session.store.ts` |
| V7.2.3 | Met | 32 random bytes, stored as a hash: `apps/api/src/users/session-policy.ts` |
| V7.2.4 | Fixed | Signing in or up ends the session the browser had (#595) |
| V7.3.1 | Met | Customers 30 days, staff 2 hours idle: `apps/api/src/users/session-policy.ts` |
| V7.3.2 | Accepted | Staff 12 hours. Customers none, the owner's decision (ADR 0012) |
| V7.4.1 | Met | The session is deleted in the database: `apps/api/src/users/session.store.ts` |
| V7.4.2 | Met | Losing the staff role and deleting an account both end all sessions: `apps/api/src/users/admin-users.service.ts`, `account-deletion.service.ts` (#599) |
| V7.4.3 | Met | All sessions end on password change, reset and new second factor: `apps/api/src/users/auth.service.ts`, `apps/api/src/users/second-factor.service.ts` |
| V7.4.4 | Met | `apps/storefront/src/account/account-nav.tsx`; sign-out button in the admin's `staff-shell.tsx` header |
| V7.4.5 | Met | `DELETE /admin/users/{id}/sessions`: `apps/api/src/users/admin-users.service.ts` |
| V7.5.1 | Met | Email cannot be changed; changing the second factor needs the password and a verified session: `apps/api/src/users/second-factor.service.ts`. The phone needs no password but plays no part in sign-in or recovery |
| V7.5.2 | Accepted | Sessions can be listed and ended without the password: quicker for somebody reacting to a theft, and misuse only signs out. Staff need their code (#595) |
| V7.6.1 | Does not apply | No identity provider |
| V7.6.2 | Met | Sessions start only from a submitted form: `apps/api/src/users/auth.controller.ts` |

## V8 Authorization

| Point | Result | Why |
|---|---|---|
| V8.1.1 | Met | `docs/api-conventions.md`, ADR 0013 |
| V8.1.2 | Fixed | `docs/api-conventions.md`, Access (#585) |
| V8.2.1 | Met | All 108 routes of that day checked; unmarked routes are refused (`apps/api/src/users/session.guard.ts`), and a test pins each route's access (`apps/api/test/route-markers.spec.ts`) |
| V8.2.2 | Met | Orders, carts, payments and sessions look up by owner or 256-bit token: `apps/api/src/orders/orders.service.ts`, `apps/api/src/cart/cart-owner.ts` |
| V8.2.3 | Met | Unknown input fields refused (`route-markers.spec.ts`), output limited to the contract (`apps/api/src/http/response-schema.ts`), revenue hidden without `reports:read` (`apps/api/src/checkout/admin-overview.service.ts`) |
| V8.3.1 | Met | Decided in the API guard and services; the Next.js apps only pass the session on |
| V8.4.1 | Does not apply | One shop, no tenants |

## V9 Self-contained tokens

| Point | Result | Why |
|---|---|---|
| V9.1.1 | Does not apply | No self-contained tokens; sessions, reset links and order links are random and looked up |
| V9.1.2 | Does not apply | As above |
| V9.1.3 | Does not apply | As above |
| V9.2.1 | Does not apply | As above |

## V10 OAuth

| Point | Result | Why |
|---|---|---|
| V10.4.1 | Does not apply | Not an OAuth server |
| V10.4.2 | Does not apply | Not an OAuth server |
| V10.4.3 | Does not apply | Not an OAuth server |
| V10.4.4 | Does not apply | Not an OAuth server |
| V10.4.5 | Does not apply | Not an OAuth server |

## V11 Cryptography

| Point | Result | Why |
|---|---|---|
| V11.1.1 | Fixed | `docs/security-data-and-keys.md` (#585) |
| V11.1.2 | Fixed | `docs/security-data-and-keys.md`, Algorithms (#585) |
| V11.2.1 | Met | `node:crypto` (OpenSSL) and `@node-rs/argon2` only (platform/sealed-token.ts, users/password.ts); no home-made primitives |
| V11.2.2 | Met | Sealed values name version and key, a previous key still opens (platform/sealed-token.ts); password hashes upgrade at sign-in (users/password.ts, users/auth.service.ts) |
| V11.2.3 | Met | AES-256, SHA-256, SHA3-256, 256-bit tokens; monobank's curve is the bank's choice |
| V11.3.1 | Met | AES-256-GCM is the only cipher (platform/sealed-token.ts) |
| V11.3.2 | Met | Same place; random 96-bit IV for each value (platform/sealed-token.ts) |
| V11.3.3 | Met | GCM tag of 16 bytes, checked, with the owner bound in as additional data (platform/sealed-token.ts) |
| V11.4.1 | Met | SHA-256 and SHA3-256; SHA-1 only inside TOTP's HMAC (users/totp.ts) and for Have I Been Pwned's lookup (users/breached-passwords.ts), both fixed by those protocols. No MD5 |
| V11.4.2 | Met | Argon2id, 19 MiB, 2 passes (users/password.ts), OWASP's minimum setting |
| V11.4.3 | Met | ECDSA over SHA-256 (payments/monobank/monobank.provider.ts), SHA3-256 for LiqPay (payments/liqpay/liqpay.provider.ts) |
| V11.4.4 | Does not apply | No key is derived from a password; the only derivation is HKDF from a random key (catalog/popular-searches.service.ts) |
| V11.5.1 | Fixed | Tokens have 256 bits, new recovery codes 140 (#606) |
| V11.6.1 | Met | We generate no key pairs outside the development fakes; monobank's signatures are verified by OpenSSL (payments/monobank/monobank.provider.ts) |

## V12 Secure connections

| Point | Result | Why |
|---|---|---|
| V12.1.1 | Phase 8 | TLS versions are a setting of the load balancer and CloudFront |
| V12.2.1 | Fixed | Provider calls refuse redirects and `ASSETS_BASE_URL` must be https in production (#606). Connections inside AWS: phase 8 |
| V12.2.2 | Phase 8 | Certificates come with ACM. Outgoing calls keep Node's certificate checks: no `rejectUnauthorized` or `NODE_TLS_REJECT_UNAUTHORIZED` anywhere |

## V13 Configuration

| Point | Result | Why |
|---|---|---|
| V13.4.1 | Met | `.git` is in `.dockerignore`, and the final images copy build output only (apps/api, apps/storefront and apps/admin `Dockerfile`) |

## V14 Data protection

| Point | Result | Why |
|---|---|---|
| V14.1.1 | Fixed | `docs/security-data-and-keys.md`, Levels and Personal data (#585) |
| V14.1.2 | Fixed | The same page, per level (#585) |
| V14.2.1 | Accepted | Tokens travel in headers, cookies or the URL fragment. Staff search by phone or email in the address, and Nova Poshta's print address holds our key by their design; the API's log drops both, the load balancer's must too (phase 8) |
| V14.2.2 | Met | The storefront's server cache is used by a client without session or cookies (`apps/storefront/src/public-api-client.ts`, `kept-api-client.ts`) |
| V14.2.3 | Met | No third-party scripts. Visits are counted by the shop's own Umami, which gets page addresses without order IDs, searches or tokens (docs/adr/0047); Claude gets hand-picked fields without customer data (docs/adr/0038, checked in assistant/); a request to the developer warns about phones and emails and is sent by a person (apps/admin/src/assistant/request-form.tsx). What staff type in the chat themselves does reach Anthropic |
| V14.2.4 | Fixed | An administrator can delete a customer's account (#599), besides the existing clean-up jobs. Contacts on old orders: once the legal period is known |
| V14.3.1 | Fixed | Signing out also forgets the guest orders this browser could open (#595) |
| V14.3.2 | Met | Pages that read cookies are rendered per request and sent as `private, no-store`; printed waybills and the helper set it themselves. Browsers never call the API directly |
| V14.3.3 | Met | localStorage: the last five searches; sessionStorage: a verification token that is useless without that account's session, removed when read (apps/storefront/src/site/recent-searches.ts, apps/storefront/src/account/link-token.ts) |

## V15 Dependencies and coding

| Point | Result | Why |
|---|---|---|
| V15.1.1 | Fixed | `SECURITY.md`, How fast weaknesses are fixed (#585) |
| V15.2.1 | Met | All 985 locked packages checked against GitHub's advisories; the one open, low, is fixed (#606) |
| V15.3.1 | Met | Every response is parsed through its contract, which drops unlisted fields; a route without one answers 500 (`apps/api/src/http/response-schema.ts`) |

## V16 Logging and errors

| Point | Result | Why |
|---|---|---|
| V16.1.1 | Phase 8 | What is logged and audited is described (docs/api-conventions.md); where logs are stored, who reads them and for how long is not decided yet |
| V16.2.1 | Met | Time, request ID, method, path, IP and status in every request line (logging/request-serializer.ts); events add user or actor ID |
| V16.2.2 | Met | Pino writes UTC epoch milliseconds (logging/pino-options.ts, default kept). Clock sync is the AWS host's |
| V16.2.3 | Phase 8 | The apps write to standard output only; the destinations come with CloudWatch |
| V16.2.4 | Phase 8 | API and worker write JSON with a request ID; the Next.js servers write plain text without one (e.g. apps/storefront/src/app/sitemap.ts), to settle with the log collection |
| V16.2.5 | Met | Allow-listed headers, no query strings (logging/request-serializer.ts), no query values (logging/error-serializer.ts), auth headers redacted (logging/pino-options.ts); test error-logs.int.spec.ts |
| V16.3.1 | Fixed | Sign-ups, sign-outs, password changes and wrong codes are logged with user ID and IP (#592) |
| V16.3.2 | Fixed | A staff route refused for the missing second factor is logged too (#592) |
| V16.3.3 | Fixed | Refusals log the problem's `code`, and which limit was reached (#592) |
| V16.3.4 | Met | Unhandled errors (http/problem-details.filter.ts), lost Redis (http/rate-limit/rate-limiter.ts), provider failures (payments/payments.service.ts); failed jobs also alert staff |
| V16.4.1 | Met | JSON escapes line breaks; the readable format is for development only (logging/pino-options.ts) |
| V16.4.2 | Phase 8 | Log storage. The audit table in Postgres is already append-only (apps/api/migrations/0005_audit_log_append_only.sql) |
| V16.4.3 | Phase 8 | Needs CloudWatch |
| V16.5.1 | Met | 5xx answers carry no detail, only the request ID (http/problem-details.filter.ts) |
| V16.5.2 | Met | Timeouts on every outgoing call; unknown outcomes are kept as unknown (shipping/nova-poshta/nova-poshta.provider.ts); Redis and Postgres calls have limits (database/database.module.ts) |
| V16.5.3 | Met | Signature checks refuse on any doubt (payments/payments.service.ts), a route without an access marker answers 500 (users/session.guard.ts), transactions roll back. Two deliberate exceptions: the breached-password check (users/auth.service.ts) and most rate limits without Redis |
