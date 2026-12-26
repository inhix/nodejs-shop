# 0012. Session authentication with tokens stored in Postgres

- Status: Accepted
- Date: 2026-12-01

## Context

Customers sign in to see their orders and check out faster; staff sign in to run the shop.
The browser talks only to the Next.js apps, which call the API from their servers
(ADR 0008), so the API never receives browser cookies directly. CLAUDE.md requires httpOnly,
Secure, SameSite session cookies, Argon2 password hashes, and that checkout keeps working
when Redis is down (ADR 0006). Sessions must be revocable at once: on logout, on a password
change, and when staff lose a role.

The project brief first placed sessions in Redis. That conflicts with ADR 0006: during a
Redis outage every signed-in customer would silently become a guest and staff could not
work at all. Email (SES) arrives in Phase 4, so email verification and password reset are
out of scope here.

## Decision

We use opaque session tokens, stored as hashes in a Postgres `sessions` table owned by the
users module. The implementation is our own (about 200 lines) and follows the OWASP Session
Management Cheat Sheet and the Copenhagen Book.

### Tokens and storage

- A token is 32 random bytes from `crypto.randomBytes`, encoded as base64url.
- Only `sha256(token)` is stored, in a unique `token_hash` column. A database dump holds no
  usable tokens, and lookup by hash removes timing attacks on the comparison.
- `sessions`: `id uuid` (UUIDv7, so the "your devices" list, revocation and the audit log
  can refer to a session without its hash), `token_hash`, `user_id` (FK, `ON DELETE
  CASCADE`, indexed), `expires_at`, `absolute_expires_at` (nullable), `last_seen_at`,
  `user_agent` (truncated to 256 characters), `created_at`, `updated_at`. No IP address is
  stored, to keep personal data to a minimum.
- One query per request loads the session with its user, filtered by both expiry columns.
  The role is read from `users` on every request, so permission changes apply at once.

### Lifetimes

| Role | Idle timeout (sliding) | Absolute limit |
|---|---|---|
| customer | 30 days | none |
| staff, admin | 2 hours | 12 hours (a long working day) |

- The lifetime is fixed from the role when the session is created.
- *Added by #585, 2026-12-26:* **customers have no absolute limit** (owner's decision). People expect a
  shop to remember them, and a forced sign-in costs orders. What a stolen session could do is small:
  no card is stored, and changing the password needs the current one. The customer ends sessions by a
  password change, a reset, or on the devices page, and is emailed about every password change.
- *Added by #585:* **the number of sessions at once is not limited**, for customers and staff alike. A
  limit would sign somebody out of their phone because they opened the shop on a third computer. The
  devices page lists the 50 most recently used (`MAX_LISTED_SESSIONS`), and "sign out everywhere else"
  ends all others, listed or not.
- `expires_at` is extended only when less than half of the idle window remains, so a
  session is written at most every 15 days (customers) or every hour (staff).
- Expired rows are ignored by the lookup. A scheduled job deletes them once BullMQ arrives
  in Phase 3.

### Rotation and revocation

- Login always creates a new session (no session fixation). There is no anonymous session
  to upgrade; guest carts use their own identifier (Phase 3).
- *Amended by #593, 2026-12-26:* signing in or up also ends the session the browser sent along, in the
  same transaction; it stayed valid before, with nobody left to end it.
- Logout deletes the session row.
- A password change deletes all of the user's sessions and issues a new one to the current
  device, in one transaction.
- A role change deletes all of the user's sessions, so the new lifetime applies.
- Users can list and revoke their own sessions; admins can revoke anyone's.
  *Amended by #484 (Y3), 2026-12-25:* `DELETE /me/sessions` ends every session but the one asking, in one
  statement. The list shows 50, so ending those one by one left the rest signed in. The user's row is
  locked first, so a sign-in under way at that moment is ended too.

### Transport

- The API never sets or reads cookies. `POST /auth/login` returns `{ token, expiresAt }` in
  the response body, and every authenticated call sends `Authorization: Bearer <token>`.
  No browser attaches this header on its own, so the API is not exposed to CSRF. A future
  mobile app uses the same header.
- The Next.js server keeps the token in an httpOnly, `Secure`, `SameSite=Lax`, `Path=/`
  cookie named `__Host-session` on its own domain. The server-side expiry is authoritative;
  Next.js sets the cookie's `Max-Age` from the expiry the API returns. Whether browsers
  accept the `__Host-` prefix on `http://127.0.0.1` in development is checked when the
  storefront login is built.
- The token is never logged, never sent to the browser in a response body, and never put
  in a URL. Logs may contain the session `id`.

### CSRF in the Next.js apps

Per the docs bundled with Next.js 16.4.6, server actions accept only `POST` and reject a
request whose `Origin` differs from `Host`, but let a request with no `Origin` header through
with a warning. `SameSite=Lax` covers that gap: browsers do not attach a Lax cookie to a
cross-site `POST`. Rules:

- State changes from the browser go through server actions.
- A route handler that changes state checks `Origin` itself.
- Running several Next.js instances needs a shared `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`
  (Phase 8).

### Passwords

- Argon2id with m = 19 MiB, t = 2, p = 1 (the OWASP minimum). A hash with older parameters
  is replaced at the next successful login.
- Passwords are normalized to Unicode NFKC before hashing, as NIST SP 800-63B recommends.
- Policy (NIST SP 800-63B): 8 to 128 characters, no composition rules, and new passwords
  are rejected if they appear in the Have I Been Pwned range API. Only the first five
  characters of the SHA-1 hash are sent; if the service is unreachable, the check is
  skipped. Its docs go into `docs/vendor/` with the code.
  *Amended by #593, 2026-12-26:* before that, a password is compared with the 5,000 most used ones
  and with words of this shop (`weak-passwords.ts`), so these are refused during an outage too.
- Emails are trimmed and lower-cased before storage and lookup. Dots and `+` tags are kept.
- A login with an unknown email still verifies against a fixed dummy hash, so response time
  does not reveal which emails exist. Registration does report an email that is taken, as
  shops commonly do; rate limits (separate ADR) limit enumeration and guessing.
- No account lockout, because it lets anyone lock out a customer; rate limits do that job.

### Redis outage

Authentication does not use Redis. Only the login rate limit depends on it; what happens
then is decided in the rate-limiting ADR.

## Consequences

- Signing in, checkout for signed-in customers, and the admin all keep working when Redis
  is down. ADR 0006 is unchanged; sessions are simply no longer one of Redis's uses.
- Every authenticated request costs one indexed Postgres read (well under a millisecond),
  and extending a session costs an occasional write.
- Revocation is immediate and transactional, and "your devices" is a plain query.
- The API's authentication is a bearer token, so the API itself needs no CSRF protection;
  the Next.js apps carry that responsibility, under the rules above.
- Staff had no second factor when this was written; ADR 0037 adds one.
- **Known limitation:** no email verification or password reset until SES (Phase 4). Both
  have since shipped: verification in ADR 0023 (#267), password reset in the amendment below.
- Revisit if k6 load tests (Phase 7) show session lookups matter: add a Redis cache behind
  the same `SessionStore` interface, with a short TTL so a revocation missed during a Redis
  outage expires quickly.

## Alternatives considered

- **Sessions in Redis** (the brief's first plan): fast and expire on their own. Common in
  e-commerce (Magento, Shopware and Medusa recommend it), usually with replicated Redis.
  Rejected because, with our single Redis node, an outage logs everyone out and a node
  replacement loses every session.
- **Postgres with a Redis cache in front** (Django's `cached_db`): fast reads and survives
  outages, but a revocation made while Redis is down can let the cached session work again
  after Redis returns. The speed gain (about 0.2 ms per request) does not justify that risk
  now; kept as the measured upgrade path above.
- **Better Auth:** a complete library with Postgres sessions by default. It would own the
  `users` schema and its own routes, outside our contracts pipeline and module rules.
- **JWT access tokens:** no lookup per request, but revocation needs a deny list or short
  lifetimes with refresh tokens, which brings back server-side state.
- **Rails-style encrypted cookie holding the session itself:** no server-side state, but
  no revocation before the cookie expires.

## Amendments

### Password reset (Phase 4)

- **Routes:** `POST /auth/password-reset/request` (`{ email }`) and
  `POST /auth/password-reset/confirm` (`{ token, newPassword }`), both public and both answering
  204. Confirm does not sign the user in (OWASP Forgot Password Cheat Sheet): they sign in with
  the new password, on every device.
- **No account enumeration:** request answers 204 whether or not an account has the email, and
  writes `user.password_reset_requested` only when one does. Its two rate limits (per client IP
  and per hashed email, ADR 0014) count every request, known email or not. The two paths differ
  by one small insert, which reveals less than registration already does (`email_taken`).
- **Token:** the machinery of email verification (ADR 0023, #267), not a new one. 32 random
  bytes (`newSecretToken`), only its SHA-256 stored on `users` (`password_reset_token_hash`,
  partial unique index; `password_reset_expires_at`), one live token per user, a new one
  replacing the old. The token is made when the worker sends the email
  (`notifications.password_reset`), so it is never kept in the outbox or Redis, and a retried
  job never replaces a link already delivered. It lives an hour from the moment it is
  emailed. The link is `{STOREFRONT_URL}/reset-password#token=…`: in the fragment, so it never
  reaches a server log. A sealed token (`TokenSealer`) is not needed: the token is never handed
  out twice.
- **Confirm:** the token must be live; then the new password passes the registration rules
  (length, Have I Been Pwned) and is hashed with Argon2id; then one transaction sets the hash,
  clears the token only if it is still live (so two confirms cannot both succeed), marks the email
  verified (#476, ADR 0023), and deletes every session of the user. The token is checked before the slow work, so a dead link costs
  no Argon2 time, and a breached password does not use the link up. A used, expired or unknown
  token answers 400 `invalid_password_reset_token`.
- **A password change** (`POST /me/password`) also cleared a pending reset token.
  *Amended by #484 (Y1), approved 2026-12-24:* it no longer does. Somebody who knows the password
  could change it every few seconds and so cancel every link the owner of the address asks for.
  The link still works once, for an hour, and only the mailbox receives it.
- **Failed sign-ins are forgotten** (*amended by #427 (O4), 2026-12-25*): a used link clears the
  window of this email from the address that used it (10 per 15 minutes, ADR 0014), or the new
  password would be refused for up to 15 minutes. It does not help someone who guesses: clearing
  takes a live link from the mailbox, and whoever has one can set the password without guessing.
  Even behind the same address as the customer, a guesser gets 10 tries more at a password that has
  just changed, and only when the customer resets. Every other address keeps its count, and the
  limit per IP (100 whatever the email) and the staff warning are untouched.
- **Not audited:** a reset is the customer's own action on their account, which
  `docs/api-conventions.md` (Auditing) leaves to structured logs. Request and reset are logged
  with the user ID (and the IP for a request), never the email or the token.
- *Amended by #588, 2026-12-26:* **the owner gets an email whenever the password changes**, in the
  account or by a reset link (`user.password_changed`, written in the same transaction): when it
  happened, and how to set a new password if it was not them. Never the password or a link that
  signs in. `create-admin` sends none: its operator tells the person the new password, and it is
  audited.
- *Amended by #588:* sign-ups, sign-outs, password changes, a wrong current password and wrong
  second factor codes are logged as sign-ins are, with the user ID and IP.

### Storefront session (2026-12-18)

- **`session_expired` in the Next.js apps.** The API client's `fetch` sends the bearer token
  and, on 401 `session_expired`, repeats the request once without it; the session guard
  refuses before any handler runs, so the repeat cannot apply a change twice. The rest of the
  request then goes on as a guest. The cookie is cleared where Next.js allows writing cookies
  (server actions, route handlers); a server component cannot, so there the stale cookie stays
  until the next server action or its Max-Age, at the cost of one extra API call per render.
- **Clearing the cookie** sets it empty with `Max-Age=0` and the same attributes. Next.js's
  `cookies().delete()` sends no `Secure`, and browsers refuse that for a `__Host-` cookie.
- **Route handlers refuse a state change with no `Origin`**, unlike server actions: browsers
  send `Origin` on every non-GET/HEAD request, so only non-browser clients lack it.
- **`__Host-` on `http://` in development:** Firefox (75+) and Chrome accept `Secure` and
  `__Host-` cookies on `http://localhost` (Chromium's `SendPrefixedCookiesLocalhost` test);
  `127.0.0.1` is checked in a browser before this is final. Safari refuses `Secure` cookies on
  plain-HTTP loopback hosts (WebKit bugs 232088, 281149, still open), so signing in there needs
  HTTPS (`next dev --experimental-https`). No fallback cookie name.

### Sliding expiry in the session cookie (2026-12-18)

The cookie's Max-Age was set once, from the `expiresAt` login returned, but the API slides
`expires_at` without telling the client, so the cookie ended at login + idle window however
active the user was: 30 days for customers, 2 hours for staff.

- **`GET /me` reports the session:** `session: { expiresAt, absoluteExpiresAt }`, as that very
  request left it (it extends the session like any other), so the expiry is never above the
  absolute limit.
- **The Next.js proxy keeps the cookie in step.** Server components cannot write cookies; the
  proxy runs before every page and can. A second cookie, `__Host-session-check` (Unix
  seconds, same attributes and Max-Age as the session cookie), says when the expiry may have
  moved: half-way between when it was set and `expiresAt`, since the API extends once less
  than half of the idle window is left. Before then the proxy reads two cookies and nothing
  else; after it, one `GET /me` sets both cookies again. A check that comes too early costs
  one call and sets the next check half-way again. A session capped at its absolute limit
  never moves again, so its next check is its end. So a customer costs one call per 15 days
  of use and staff one per hour, never a call per page view.
- **Failures never block a page:** `session_expired` clears both cookies; the API unreachable,
  slower than 2 seconds, or answering anything else moves the check a minute later.
- **Tampering with the check cookie** only hurts the client: a far-off value lets its own
  cookie end early (it signs in again), a past one costs its own page views a call each
  (rate-limited per IP like any other).
- **A refreshing response is never shared.** It carries the token in `Set-Cookie`, even on a page
  Next.js would send as cacheable (prerendered or ISR), so the proxy sets
  `Cache-Control: private, no-store` on it; a CDN that stored it would sign the next visitor in
  as this customer. Responses that write no cookie keep the page's own caching.
- **Only GET and HEAD are checked.** A server action (POST) may sign in or out and write the
  session cookie itself; re-setting the token the request started with in the same response
  could undo that write.
- *Amended by #427 (O8), 2026-12-25:* **a check that wrote the session cookie is repeated a minute
  later.** A check still running in one tab can answer after a sign-out or password change in
  another, and its `Set-Cookie` then puts the old cookie back. The API refuses that session, so it
  opens nothing, but the header could say "signed in" for up to 15 days. The check cookie now also
  holds the expiry the cookies were written for (`<check at>.<expires at>`). The repeated check
  removes all cookies if the session has ended. Otherwise it finds the expiry unmoved, leaves the
  session cookie alone and goes back to the half-way rule: one more call per 15 days of use for a
  customer, per hour for staff. After a password change undone like this, the person signs in again.
- **Alternatives considered:** a `Session-Expires` header on every authenticated response is
  free to read, but most API calls happen while a server component renders, where the value
  cannot be written; only server actions and route handlers could use it, and pages that use
  neither would still lose the session. Asking the API from the proxy on every request is
  correct but costs a call per page view and prefetch. A cookie Max-Age of the absolute
  limit (or a fixed long one) with the API deciding alone would leave a dead cookie, and one
  extra API call per render, for every session that ended while idle.

### Admin sign-in (2026-12-21)

- **One implementation.** The cookie, bearer `fetch`, sliding refresh, Problem Details mapping
  and `Origin` check moved from the storefront into `packages/next-session` (#324); both apps use
  it, with the same cookie names and attributes. Each app passes its own `API_URL`.
- **Staff only, checked twice.** The admin's proxy sends a request without a session cookie to
  `/login?next=…` (a cookie check, no API call). Every staff page then asks `GET /me` once per
  request and lets only `staff` and `admin` through; layouts are not rendered again on
  client-side navigation, so the pages ask too. The API stays the authority (403 `forbidden`).
- **Customers are signed out at once.** Login answers the role with the session; for a
  customer the admin ends that session (`POST /auth/logout`), keeps no cookie, and shows
  "no access".
- **"Session ended" after the cookie is gone.** When a staff session reaches its idle or
  absolute limit, the browser drops `__Host-session` (its Max-Age ends with the session), so
  the next request looks like a first visit. A `__Host-had-session` cookie (`1`, httpOnly,
  30 days, set at sign-in and cleared at sign-out) lets the proxy add `expired=1`, and the
  login page says the session ended. It carries no identity; changing it only changes that
  message.
