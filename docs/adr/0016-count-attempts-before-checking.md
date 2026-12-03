# 0016. Count sign-in attempts before checking them

- Status: Accepted
- Date: 2026-12-03

## Context

ADR 0014 limits failed logins (per IP and per email + IP) and wrong current passwords on a
password change. It says the API "checks the window before the attempt and counts it only if it
fails", and that during a Redis outage only the two failed-login limits keep counting, in each
instance's memory.

The code review of sign-in (#88, finding A1) showed what that order allows. Reading the counter
and adding a failure are two steps with an Argon2 check (tens of milliseconds) between them.
Parallel requests all read the counter before any failure is added, so a burst of 30 guesses
was checked in full against a limit of 10; the per-IP limit of 600 requests a minute was the
only real ceiling. The password-change limit had the same gap, and during a Redis outage it let
every attempt through (finding A8), so a stolen session could guess the current password
without limit.

## Decision

- **Count first.** Every login and password-change attempt takes a slot in its windows before
  the password is checked, with the same atomic Redis increment as every other limit
  (`RateLimiter.consume`). An attempt over the limit is refused with 429 before any check runs.
- **Give the slot back when the attempt does not fail** (`RateLimiter.release`: an atomic
  decrement, never below zero, that keeps the window's TTL). So the limits still count failures
  only, as ADR 0014 intends: a successful login gives back its IP slot and clears the email + IP
  window; a password change that does not fail on the current password gives its slot back.
- **Password-change failures count in memory while Redis is down**, like failed logins, so a
  stolen session cannot guess during an outage.

Everything else in ADR 0014 stands: the limits, keys, windows, 429 responses and the Redis
outage behaviour of the other limits.

## Consequences

- A burst cannot exceed a limit, on one instance or across instances sharing Redis. During a
  Redis outage each instance counts on its own (limit times instances), as before.
- Attempts in progress count toward the limit until they finish. A user who has failed 9 times
  and sends two requests at once may see the second refused even if the first succeeds;
  acceptable at these numbers.
- One more Redis call per successful login and password change (the release).

## Alternatives considered

- **Keep check-then-count and add a per-key lock:** serialises attempts per key, but needs a
  distributed lock with its own timeouts and failure modes. Counting first gets the same
  guarantee with the increment we already have.
- **Count every attempt, never give slots back:** simplest, but a household or office behind
  one IP would be limited by successful sign-ins, which ADR 0014 deliberately avoids.
