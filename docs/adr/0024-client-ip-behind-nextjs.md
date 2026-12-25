# 0024. The client IP behind the Next.js servers, and shared IPs

- Status: Accepted
- Date: 2026-12-18

## Context

Browsers talk only to the Next.js servers, which call the API (ADR 0008). ADR 0014 keys most
rate limits on the client IP and marks two steps as required before production: the Next.js
servers forward the browser's IP in `X-Forwarded-For`, and `TRUST_PROXY` names the hops
allowed to set it. Without them every customer counts as the Next.js server's IP: one
600-requests-a-minute limit for the whole shop, and 100 failed sign-ins or 10 sign-ups an
hour from anyone blocking everyone (#136, from the review in #135).

Two paths reach the API in production:

1. Browser → public ALB → Next.js → API, over the private network (optionally through an
   internal ALB).
2. Anyone → public ALB → API, for webhooks from payment providers (`PUBLIC_API_URL`).

An ALB appends the address it received the connection from to `X-Forwarded-For` (its
default `append` mode). Next.js keeps an incoming `X-Forwarded-For` as it is and only sets
it to the peer address when there is none (checked in `next/dist/server/base-server.js` of
the installed version); it never appends the ALB's address.

The owner confirmed that Ukrainian mobile carriers often put many customers behind one public
IPv4 address (carrier-grade NAT). ADR 0017 counts IPv6 by /64; nothing covers shared IPv4.

## Decision

### Forwarding

- Every API call a Next.js server makes sends the `X-Forwarded-For` of the browser's request
  on: `getApiClient()` in each app reads it with `headers()` and passes it through
  `clientIpHeaders()` from `@shop/api-client`. The helper keeps only the rightmost run of
  valid IP addresses (at most 10); what a client wrote further left is dropped. It does not
  pick the client itself: the API alone decides which entries to believe.
- The API believes `X-Forwarded-For` only from the addresses in `TRUST_PROXY`, as before
  (Fastify's `trustProxy`, read right to left until the first untrusted address).
- **Production refuses to boot unless `TRUST_PROXY` is a list of addresses or CIDR ranges**:
  the Next.js servers' subnets and the ALBs' subnets. A hop count is refused in production,
  because on path 2 it would trust the hop a direct caller adds and let that caller choose
  its IP. With ranges, path 1 yields the address the ALB appended for the browser, and path 2
  yields the caller's own address, whatever either wrote.

This relies on the network, which Terraform sets up in Phase 8:

- The Next.js tasks accept traffic only from the ALB (security group): a browser reaching
  them directly could write its own `X-Forwarded-For`, and Next.js would pass it on.
- The ALBs keep the `append` mode for `X-Forwarded-For`.
- Next.js calls the API over the private network, not through the public address, so the
  NAT gateway's address never appears as a hop.

### Shared IPv4 addresses

- Every per-IP limit stays keyed on the client IP. The per-request limit runs before routing,
  where a session is not yet known: keying on the bearer token without checking it lets a
  client make up a fresh limit per request, and checking it costs a Postgres read on every
  request, including the floods the limit is there to stop. Limits on what a signed-in user
  does are already per user (wrong current passwords, verification emails).
- The numbers in ADR 0014 stay until the Phase 7 load tests measure traffic from one shared
  address. If they show refusals, sign-ups (10 an hour) are raised first: they are the
  lowest limit and the one a marketing campaign hits; the others count failures only or are
  far above one page view's calls.

## Consequences

- The per-IP limits count each customer (or each carrier address), not the Next.js servers.
  Two customers behind one Next.js server have separate limits; the integration test in
  `test/http/rate-limit.int.spec.ts` checks this, and that neither the Next.js server's IP
  nor an address the browser wrote is ever the key.
- A production deploy without `TRUST_PROXY` ranges fails at boot instead of throttling the
  whole shop. The worker reads the same config, so it needs the variable too.
- Customers behind one carrier-grade NAT address share its limits, as ADR 0017 already
  accepted for one IPv6 /64; how often that bites is measured in Phase 7, not guessed.
- Pages that call the API render per request, since they read the request's headers; pages
  that need no API data can still be static.

## Alternatives considered

- **A dedicated header (`X-Client-IP`) signed with a secret shared by Next.js and the API:**
  works without network rules, but adds a secret to rotate in three services and duplicates
  what `TRUST_PROXY` and the subnets already guarantee.
- **Next.js picks the client IP and sends one address:** it would need its own copy of the
  trusted-hop list; one place deciding is simpler to keep right.
- **Keying signed-in traffic on the session:** see above; reconsider if Phase 7 shows the
  per-request limit refusing signed-in customers on shared addresses, together with a cheap
  session check (ADR 0012's planned cache).
- **Raising every limit now:** no data yet on how many of our customers share an address;
  higher numbers also help guessing and sign-up probing.

## Amendments

- **2026-12-25 (#557): shared IPv4 addresses measured, two limits raised.** With 25 very active
  customers behind one address the load test had 54% of requests refused (`docs/load-tests.md`),
  but it calls the API directly. In the storefront, of the pages customers browse only catalog
  pages count towards the visitor's IP, with two requests a view (three before #553): the home
  page, the header and product pages use answers the storefront keeps (ADR 0008), asked for from
  its own IP. Suggestions, the cart, checkout and the account count too. So 600 requests a minute
  are up to 300 catalog pages a minute for everyone behind one address, which is judged enough.
  Raised: sign-ups from 10 to 30 an hour, searches and filters from 120 to 300 a minute (ADR
  0014). Still not keyed on the session, for the reasons above.
- **2026-12-22 (#336): the browser's `User-Agent` goes on too.** The API records a new
  session's User-Agent for the account's device list, and every session made through a Next.js
  app recorded the Next.js server's own ("node"). `clientHeaders()` in `@shop/api-client` adds
  the browser's User-Agent to `X-Forwarded-For`; the storefront and the admin send it with every
  API call. Nothing trusts it: it is only shown to the account's owner, and the API caps its
  length. The session check in `@shop/next-session` still sends the IP only (it starts no session).
