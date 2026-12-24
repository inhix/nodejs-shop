# 0014. Rate limiting

- Status: Accepted; how failures are counted, and the password-change limit during Redis
  outages, superseded by 0016; client keys and Redis failure handling refined by 0017; client
  IP forwarding and production `TRUST_PROXY` settled by 0024; staff cross-IP login limit, guest
  card order and order action limits added later (see below)
- Date: 2026-12-02

## Context

Sign-in, sign-up and password changes invite guessing: credential stuffing from one machine,
password guessing on one account, and sign-up probing to learn which emails have accounts
(ADR 0012 says so on purpose). Every route also needs a ceiling so one client cannot exhaust
the API. Limits must be shared by every API instance on ECS, and ADR 0006 requires the shop
to keep working when Redis is down.

Browsers talk only to the Next.js servers (ADR 0008), which call the API. Without extra
work, the API sees the Next.js server's IP for every customer, and a per-IP limit would
throttle all customers together.

## Decision

We limit requests in the API with our own fixed-window counters in Redis
(`src/http/rate-limit/`, about 150 lines), no library.

### Algorithm

- One counter per key and window: a Lua script increments `ratelimit:<scope>:<key>`, sets
  the TTL on the first hit (and on any key that lost it), and returns the count and time left,
  in one atomic round trip.
- Fixed windows let a client send up to twice a limit across a window boundary. At the
  numbers below that is acceptable; GitHub's API limits work the same way.
- Over the limit: `429` Problem Details with `code: rate_limited` and `Retry-After` in
  seconds. No rate-limit headers on other responses: our clients are our own Next.js servers,
  and the headers would show an attacker how much budget is left.

### Limits

| Limit | Key | Allowed |
|---|---|---|
| Every route except `/health/*` | client IP | 600 per minute |
| Failed logins | client IP | 100 per 15 minutes |
| Failed logins | email + client IP (hashed) | 10 per 15 minutes |
| Failed logins on a staff or admin account | user, all IPs together | 50 per hour |
| Sign-ups | client IP | 10 per hour |
| Checkouts (`POST /store/checkout`, #182 H4) | client IP | 10 per minute |
| Guest card orders placed | client IP | 10 per hour |
| Cancels and switches to COD (`POST /store/orders/:id/...`) | client IP | 10 per minute |
| New guest carts (an add without a valid `X-Cart-Token`, #198 L14) | client IP | 30 per minute |
| Wrong current password (`POST /me/password`) | user | 10 per 15 minutes |
| Wrong second factor codes (ADR 0037) | user | 5 per 15 minutes |
| Password reset emails (`POST /auth/password-reset/request`) | client IP | 20 per hour |
| Password reset emails (`POST /auth/password-reset/request`) | email (hashed) | 3 per hour |

- Login and password limits count failures only: the API checks the window before the
  attempt and counts it only if it fails. A successful login clears the email + IP window.
- There is deliberately **no limit per email across IPs for customers**: anyone could then
  lock a customer out of their account by failing logins on their email (OWASP). Distributed
  guessing on one customer account is left to the per-IP limits and, later, the WAF. The
  password reset limit per email is the exception: it limits only reset emails, never signing
  in, so the most it does to a customer is delay a reset by an hour, and it stops anyone
  flooding their inbox.
- Password reset requests count every attempt, whether or not the email has an account, so
  the limits reveal nothing about which emails exist.
- **Staff and admin accounts do have one**, keyed by user ID, counted first like every
  sign-in limit (ADR 0016). The trade-off is the other way round for them: they reach every
  order and customer, had no second factor when this was decided (ADR 0037 adds it), and are few, so many IPs guessing one staff
  password is the bigger risk, and an hour without a new sign-in (existing sessions keep
  working) is the smaller cost. Hence a high threshold (NIST SP 800-63B allows up to 100
  consecutive failures), a window that clears itself, and a structured warning
  (`event: staff_login_failures_across_ips`, user ID and role, no email) when an account
  reaches it, for staff to act on (block at the WAF, change the password). A success gives its
  own slot back but never clears the window, so an attack does not get a fresh budget when the
  real person signs in. Only accounts that exist and are staff get a window; unknown emails and
  customers never do. A refusal (429 instead of 401) tells an attacker who has already failed
  50 times that the email is a staff account; accepted. Once a second factor (ADR 0037) is
  required for every staff account, it replaces this as the main defence.
- **Guest card orders are limited per IP**, not only per cart (#182 H4 counts at most 3 unpaid
  card orders per guest cart, but a fresh cart token starts again at zero). The slot is taken
  before the checkout runs and given back unless it places a new guest card order, so refused
  checkouts and repeats of a placed one do not count (ADR 0016). Not keyed on the phone: the
  caller types it, so a script varies it freely, and keying holds on it would let anyone block
  a real customer's number. Cash on delivery keeps its limit per phone (#167); customers keep
  theirs per account. Fails open when Redis is down, like every other non-sign-in limit:
  checkout must keep working, and the per-cart limit still holds.
- **Cancel and switch to COD** share one per-IP limit, counted before the order is looked up.
- The per-IP limit runs in a Fastify `onRequest` hook, before routing, so unknown URLs count
  too. Health probes are exempt: the load balancer sends them at a fixed rate.
- The values live in `RATE_LIMITS` (`policies.ts`).

### Client IP

- `TRUST_PROXY` (validated at startup) lists the proxies allowed to set `X-Forwarded-For`:
  a hop count or IPs/CIDR ranges, passed to Fastify's `trustProxy`. Unset (the default), the
  client IP is the TCP peer and a forged header is ignored. "Trust everyone" is rejected.
- **Required before production:** the Next.js servers must forward the browser's IP in
  `X-Forwarded-For` when they call the API (with the storefront login, Phase 5), and
  `TRUST_PROXY` must name the Next.js and ALB hops (Terraform, Phase 8).

### When Redis is down

- Every limit lets requests through (ADR 0006), except the two failed-login limits, which
  count in a bounded in-memory map in each instance (ADR 0012). With N instances, an attacker
  gets up to N times the login limit during an outage. The wrong-current-password and the two
  password reset limits count in memory too, so an outage does not turn the reset form into
  an open mail relay. So do the two verification email limits (#484 Y2, 2026-12-24): the emails
  wait in the outbox and would all go out when Redis returns.
- The limiter logs a warning at most once a minute while Redis is down.

## Consequences

- Guessing passwords or probing sign-ups from one IP is cut off quickly, without locking out
  real customers.
- The per-IP limit is only meaningful once `TRUST_PROXY` and the Next.js forwarding are in
  place; until then, in production every request through Next.js would share one IP. This
  must be done before launch, not after.
- Each request costs one Redis round trip (sub-millisecond on ElastiCache).
- Right after an API instance starts, while Redis is still connecting, limits fail open for a
  moment.
- Changing a limit is a code change and a deploy.

## Alternatives considered

- **`@nestjs/throttler` with a third-party Redis storage:** two more dependencies, and less
  control over failure counting and Redis outages (decided in #57).
- **Sliding windows** (Cloudflare's approximation) or **token buckets** (Stripe): smoother
  at window boundaries, more code; revisit if boundary bursts become a problem.
- **Only at the edge (AWS WAF rate-based rules):** coarse IP limits only; WAF cannot count
  failed logins or key on email + IP. Planned as an outer layer in Phase 8, not a substitute.
- **A per-email limit across all IPs:** stops distributed guessing on one account, but lets
  anyone lock a customer out.
- **Rate-limit headers (`RateLimit`, `RateLimit-Policy`) on every response:** useful for
  public APIs; ours has no public clients yet.
