# 0017. Rate-limit keys and failure modes

- Status: Accepted
- Date: 2026-12-03

## Context

ADR 0014 keys the per-IP limits on "client IP", lets most limits through when Redis is down,
and counts the sign-in limits in a bounded in-memory map instead (ADR 0012, 0016). The review
of the HTTP layer (#97) found three ways this failed in practice:

- **A Redis that stops answering held every request.** "Redis down" was detected only when the
  client knew it was disconnected. During a failover a socket can stay open while Redis is
  silent; the per-IP check then waited without a limit, on every route, checkout included,
  while the health checks still reported the instance healthy (finding B1).
- **The in-memory fallback could be emptied on purpose.** When full it dropped its oldest
  windows. During an outage an attacker could fill it with junk sign-ins and drop the window
  they were being counted in (B2).
- **IPv6 clients got a fresh limit per address.** One customer is usually given a whole /64:
  2^64 addresses, each counted as a new client (B3). An IPv4 address written as IPv6
  (`::ffff:a.b.c.d`) was also counted apart from the same address written as IPv4.

## Decision

- **Every limiter call to Redis has a 200 ms deadline.** Redis answers in about a millisecond;
  a later answer counts as "Redis down", with the same outcome as a closed connection: the
  limit lets the request through, or counts in memory for the sign-in limits.
- **The in-memory fallback refuses new windows when it is full** (after dropping expired ones),
  instead of dropping live ones. It holds up to 100,000 windows, about 10 MB. Sign-in checks
  the IP limit before creating the email + IP window, so attempts the IP limit refuses create
  nothing.
- **Clients are counted by a normalised key:** IPv4 as is; IPv4 written as IPv6 as IPv4; IPv6
  by its /64 network. This applies to every per-IP limit and to the email + IP key. It is what
  express-rate-limit (`ipv6Subnet`), Cloudflare and AWS WAF do.
- Only the load balancer's exact probe URLs (`/health/live`, `/health/ready`) skip the per-IP
  limit; ADR 0014's "`/health/*`" meant these. Readiness reuses its result for one second.

Everything else in ADRs 0014 and 0016 stands.

Later limits follow the same rules: the guest card order and order action limits (ADR 0014)
use the normalised client key and let requests through when Redis is down; the staff
cross-IP login limit is keyed by user ID, not by client, and counts in memory while Redis is
down, like the other sign-in limits. Its windows exist only for staff accounts, so they add
little to the in-memory fallback's 100,000 windows.

## Consequences

- A stalled Redis adds at most 200 ms to a request, then the API carries on without it.
- During a Redis outage, if more than 100,000 sign-in windows are live in one instance, new
  clients' sign-ins are refused until windows expire (at most 15 minutes). An attacker would
  need about a thousand distinct IPv4 addresses or IPv6 /64s to cause that, since each IP is
  limited to 100 failed attempts; we prefer that to letting guesses through.
- Everyone in one IPv6 /64 shares a limit, as everyone behind one IPv4 NAT already does.
- A limiter command that times out may still run in Redis later; at worst it counts one hit.

## Alternatives considered

- **A command timeout in the Redis client:** node-redis has no per-command timeout we could rely
  on across versions; a deadline around our own calls is explicit and tested.
- **Evicting per scope, or keeping eviction with a bigger map:** still lets an attacker push out
  a live window once the map is full.
- **Counting IPv6 by /56 or /48:** fewer keys, but more unrelated customers share a limit; /64
  is the common default and the smallest block a customer is normally given.
