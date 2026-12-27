# 0014. Rate limiting

- Status: Accepted; how failures are counted, and the password-change limit during Redis
  outages, superseded by 0016; client keys and Redis failure handling refined by 0017; client
  IP forwarding and production `TRUST_PROXY` settled by 0024; staff cross-IP login limit, order
  and order action limits added later (see below)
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
- Over the limit: `429` Problem Details with `code: rate_limited` (or the policy's own `refusal`)
  and `Retry-After` in seconds. No rate-limit headers on other responses: our clients are our
  own Next.js servers, and the headers would show an attacker how much budget is left.

### Limits

| Limit | Key | Allowed |
|---|---|---|
| Every route except `/health/*` | client IP | 600 per minute |
| Failed logins | client IP | 100 per 15 minutes |
| Failed logins | email + client IP (hashed) | 10 per 15 minutes |
| Failed logins on a staff or admin account (only a warning and an email, see below) | user, all IPs together | 50 per hour |
| The email about them | user | 1 per hour |
| Sign-ups (10 until #557) | client IP | 30 per hour |
| Checkouts (`POST /store/checkout`, #182 H4) | client IP | 10 per minute |
| Orders placed by guests and accounts without a confirmed email, card and COD together (#423) | client IP | 30 per hour |
| Cancels and switches to COD (`POST /store/orders/:id/...`) | client IP | 10 per minute |
| Discount code checks (`POST /store/discount-codes/check`, #293) | client IP | 20 per minute |
| New guest carts (an add without a valid `X-Cart-Token`, #198 L14) | client IP | 30 per minute |
| Searches and filters (`GET /store/products` and `/store/facets` with `q` or a filter, #425 N4; 120 until #557) | client IP | 300 per minute |
| Wrong current password (`POST /me/password`) | user | 10 per 15 minutes |
| Password changes that succeed (`POST /me/password`, #613) | user | 5 per hour |
| Wrong second factor codes (ADR 0037) | user | 5 per 15 minutes |
| Verification emails (`POST /me/email-verification`, #267) | user | 1 per minute |
| Verification emails (`POST /me/email-verification`, #267) | user | 5 per day |
| Password reset emails (`POST /auth/password-reset/request`) | client IP | 20 per hour |
| Password reset emails (`POST /auth/password-reset/request`) | email (hashed) | 3 per hour |
| Questions to the staff's helper (`POST /admin/assistant/questions`, ADR 0038) | user | 30 per hour |
| Product texts (`POST /admin/assistant/product-texts`, ADR 0038) | user | 30 per hour |
| Requests to the developer (`POST /admin/assistant/requests`, ADR 0039) | user | 10 per day |

- Login limits and the one on wrong current passwords count failures only: the API checks the window before the
  attempt and counts it only if it fails. A successful login clears the email + IP window.
- There is deliberately **no limit per email across IPs for customers**: anyone could then
  lock a customer out of their account by failing logins on their email (OWASP). Distributed
  guessing on one customer account is left to the per-IP limits and, later, the WAF. The
  password reset limit per email is the exception: it limits only reset emails, never signing
  in, so the most it does to a customer is delay a reset by an hour, and it stops anyone
  flooding their inbox.
- **Successful password changes have a limit of their own** (#613, 2026-12-26), since each sends an
  email to the account's address, confirmed or not. A change that is refused does not count.
- Password reset requests count every attempt, whether or not the email has an account, so
  the limits reveal nothing about which emails exist.
- **Staff and admin accounts have a warning instead**, keyed by user ID: 50 failed logins in an hour
  from all IPs together log `event: staff_login_failures_across_ips` (user ID and role, no email),
  for staff to act on (block at the WAF, change the password). A success gives its own slot back
  but never clears the window, so an attack under way stays counted. Until every staff account
  needed a second factor (ADR 0037) the 51st attempt was refused; that let anyone who knew a staff
  email keep the person from signing in (#423 M9), and a guessed password no longer opens anything.
  *Amended by #678, 2026-12-27:* it also emails `STAFF_ALERT_EMAIL`, at most once an hour, because nobody
  reads the log. The email has a limit of its own (#686): a sign-in under way holds a slot for a
  moment, so the failed attempts' count alone could skip the 50th or reach it twice. Only a failed attempt causes it, so the real person signing in never does.
  Only accounts that exist and are staff get a window; unknown emails and customers never do.
- **Sign-ups and catalog searches were raised for shared addresses** (#557, 2026-12-25; ADR 0024).
  Sign-ups have the same 30 an hour as orders below, for the same reason; each costs a password
  hash and an email to a typed address, so not more. Searches and filters became about ten times
  cheaper with #503, and a page view makes two, so 300 allow 150 views a minute.
- **Orders without a confirmed email are limited per IP.** *Amended by #423 (M6, M7), 2026-12-25;
  before, only guests' card orders were, 10 an hour.* The limits per cart (3 unpaid card orders,
  #182 H4), per phone (2 COD orders under way, #167) and per account all start again with a fresh
  cart, phone or account, so a script was held only by the 10 checkouts a minute. Each order holds
  stock and sends an email to whatever address was typed.
  - **Who:** guests, and customers whose email is not confirmed. Not staff or customers with a
    confirmed email; their orders do not use up the share of others behind the same IP either.
  - **What counts:** only a checkout that places a new order. The slot is taken once checkout knows
    that the request is not a repeat of a placed order, before it locks the cart and stock, and is
    given back when checkout is refused for any reason, this limit included (ADR 0016). So a
    customer who corrects a mistake loses nothing, and a repeat with the same `Idempotency-Key` is
    answered even when the limit is reached. Switching a card order to COD does not count: the
    order was counted when it was placed.
  - **Why 30:** mobile operators put many customers behind one IPv4 address (carrier NAT), and a
    wrong refusal loses a sale. The old 10 covered only guests' card orders; now COD and new
    accounts count too, so the same number would refuse more real customers. 30 is one order every
    two minutes from one address, and 20 times fewer than the 600 an hour a script could place
    (10 checkouts a minute). This is an estimate, not a measurement: after launch, look for refused
    checkouts (429 on `POST /store/checkout`), and raise it if real customers meet it.
  - **The answer** is 429 with its own code, `order_limit`, because the customer can do more than
    wait: the storefront says that the wait is an hour at most, and that an account with a confirmed
    email can order now.
  - Not keyed on the phone or email: the caller types them, so a script varies them freely, and
    keying on them would let anyone block a real customer. Fails open when Redis is down, like every
    other non-sign-in limit: checkout must keep working, and the limits per cart, phone and account
    are in the database and still hold.
  - *Alternatives:* 10 for everything (one busy hour behind one operator's address could
    reach it); one limit each for card and COD (a script gets both); waiting for phone verification
    (#344), which would replace this limit's job.
- **Cancel and switch to COD** share one per-IP limit, counted before the order is looked up.
- The per-IP limit runs in a Fastify `onRequest` hook, before routing, so unknown URLs count
  too. Health probes are exempt: the load balancer sends them at a fixed rate.
- The values live in `RATE_LIMITS` (`policies.ts`).

### Client IP

- `TRUST_PROXY` (validated at startup) lists the proxies allowed to set `X-Forwarded-For`:
  a hop count or IPs/CIDR ranges, passed to Fastify's `trustProxy`. Unset (the default), the
  client IP is the TCP peer and a forged header is ignored. "Trust everyone" is rejected.
  *Amended by #427 (O5), 2026-12-25:* so are `0.0.0.0/0` and `::/0` in production, alone or in a
  list. Elsewhere they are still taken, so an existing local setup keeps starting.
- **Required before production:** the Next.js servers must forward the browser's IP in
  `X-Forwarded-For` when they call the API (with the storefront login, Phase 5), and
  `TRUST_PROXY` must name the Next.js and ALB hops (Terraform, Phase 8).

### When Redis is down

- Every limit lets requests through (ADR 0006), except the two failed-login limits, which
  count in a bounded in-memory map in each instance (ADR 0012). With N instances, an attacker
  gets up to N times the login limit during an outage. The wrong-current-password and the two
  password reset limits count in memory too, so an outage does not turn the reset form into
  an open mail relay. So do the two verification email limits (#484 Y2, 2026-12-24): the emails
  wait in the outbox and would all go out when Redis returns. *Amended by #477 (V25),
  2026-12-25:* and so do failed logins per staff account, which only warn, and wrong second factor
  codes (ADR 0037).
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
