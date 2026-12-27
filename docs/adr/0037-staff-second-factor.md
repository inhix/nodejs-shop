# 0037. A second factor for staff, checked by the API on each session

- Status: Accepted
- Date: 2026-12-24

## Context

A staff or admin password opens every order and customer. Rate limits slow guessing down
(ADR 0014), but do nothing against a password that was reused elsewhere or typed into a fake page.
ADR 0012 left this open until Phase 7 (#446).

The storefront and the admin app sign in through the same `POST /auth/login`, and the role comes
from the user. So a staff password typed into the storefront gives a session with staff rights. A
check in the admin app alone would protect nothing.

## Decision

**An authenticator app (TOTP, RFC 6238):** SHA-1, 6 digits, 30 seconds, the settings every app
supports. About 60 lines on `node:crypto`, tested with the RFC's published values; no dependency.

**The API checks it, on the session.** `sessions.second_factor_passed_at` says whether a session
passed it. The guard refuses every route with `@RequirePermission` until it has: with 403
`second_factor_setup_required` while the account has no second factor, else with 403
`second_factor_required`. There is no transition period and no way to turn it off (owner's decision).
The password still signs a person in, so `POST /auth/login` is unchanged, customers notice nothing,
and staff can shop in the storefront with the password alone. `GET /me` reports `secondFactor`:
`off` (customers), `setup_required`, `required` or `verified`. The admin app sends staff without one
from the password straight to setting it up.

**Passing it replaces the session** with a new token (OWASP: a new session ID when rights grow),
with the staff lifetime of ADR 0012: 2 idle hours and 12 hours at most, so a code after every longer
break and at least one a day. There is no "remember this device" (owner's decision): it would let a stolen laptop skip the code.

**Routes,** under `/me/second-factor`, for staff and admins only:

| Route | Needs | Does |
|---|---|---|
| `GET /` | a session that passed | says how many recovery codes are unused, never the codes |
| `POST /` | the password | returns a new secret, which does nothing yet |
| `POST /confirm` | a code from the app | turns it on, ends every session, returns a new one and the recovery codes |
| `POST /verify` | a code from the app, or a recovery code | replaces this session with one that passed |
| `POST /recovery-codes` | a code from the app | replaces the recovery codes |

- Replacing the app needs a session that passed the current one; the old app works until the new
  one is confirmed.
- An admin removes a colleague's with `DELETE /admin/users/{id}/second-factor`, which also signs
  them out. Never their own. Making someone a customer removes it too.

- For someone no admin can help, above all the only admin, `reset-second-factor` does the same from
  the server, like `create-admin` (`docs/runbooks/staff-second-factor.md`). Whoever can run it
  already has the database.

*Amended by #575, 2026-12-26:* a reset, from the admin or the server, also ends the password, and the
person is emailed a one-time link to set a new one (ADR 0012). Before, whoever knew the old password
could set up a phone of their own first. The price: they need their mailbox.
A changed password no longer starts the 12 hours again either: the new session ends when the old one
would have.

*Amended by #477 (V12), 2026-12-25:* this said "about one code a day", which left out the idle limit.
The owner keeps that limit: a longer one would leave an unattended computer open.

*Amended by #477 (V11), 2026-12-25:* making someone a customer removes their second factor; the
`user.role_changed` entry now says so (`secondFactor`: from true to false). No email about it: the
one for a reset asks the person to set up a new one, which a customer cannot.

*Amended by #477 (V4), 2026-12-25:* the answer to `/confirm` or `/recovery-codes` can be lost after
the change was made, and with it the only sight of the new recovery codes. The admin app then says
that the change may already work, that no entry should be deleted from the app, and how to get new
codes. "Безпека" shows the number of unused codes (`GET /`). The number alone does not show the
problem, because it is 10 after a lost answer too, so the advice to replace codes one does not have
is always beside it.

**Storage:**

- The secret is encrypted with AES-256-GCM (`TokenSealer`) under its own key, `SECOND_FACTOR_KEY`,
  and bound to the user. Production refuses to start with the development key.
- To rotate the key, keep the old one as `SECOND_FACTOR_KEY_PREVIOUS`: each secret moves to the new
  key when its owner next enters a code. `reseal-second-factors` moves the rest and says when the old
  key can be removed.

*Amended by #477 (V7), 2026-12-25:* nothing showed whose secret still used the old key, so it could
never be removed safely, and without it recovery codes failed with 500 too. Hence the command above.
A recovery code no longer needs the secret, so it works with a lost key as well.
- 10 recovery codes of 140 random bits, each used once (80 before #605; those still work). Only their SHA-256 is stored; with that much
  randomness a slow hash adds nothing.

**Limits:**

- A code works once: the step of the last accepted code is stored, and it and earlier ones are
  refused. The row is locked, so of two uses at the same moment one fails.
- One step of clock drift either way is accepted.
- 5 wrong codes per user in 15 minutes, counted before the check (ADR 0016), in memory while Redis
  is down. Reaching it logs a warning (`event: second_factor_failures`): whoever is trying knows
  the password.
  *Amended by #477 (V5), 2026-12-25:* it also emails the shop (`STAFF_ALERT_EMAIL`), through the
  outbox (`user.second_factor_limit_reached`), because nobody reads the log. The alert names the
  colleague's account by its email address, says when, and what to do; never a code. The fifth wrong
  code writes it, and nothing is checked after that until the window ends, so there is one per
  lockout. While Redis is down, each API instance counts for itself and may send its own.
- Every wrong code gets the same answer, 400 `incorrect_code`.

**Audit log:** `second_factor.enabled`, `.replaced`, `.reset`, `.recovery_code_used` and
`.recovery_codes_replaced`.

**An email to the person** for each of these (#473), through the outbox (ADR 0018, ADR 0023): what
changed, when, and to set a new password if it was not them. The entry and the event are written
together in the transaction that makes the change (`SecondFactorChanges`). Never a code or key.

**Customers have none** (*added by #585, 2026-12-26*). Few would use it in a shop, no card is stored,
and a customer's account opens only their own orders. Their protection is the password rules, the limits
on failed sign-ins (ADR 0014) and the email about every password change.

**Rollout:** the API first, then the admin screens, then required for every staff and admin account
(#446, 7d-1 to 7d-3).

## Consequences

- A stolen password no longer opens the admin.
- While an account has none (new or promoted), whoever has its password can set up
  their own. The person notices (an email, and all their sessions end), and an admin resets it. So
  new staff should set theirs up at once.
- Failed logins on a staff account from many IPs only warn: in the log, and by email since #678 (ADR 0014).
- Scripts that call staff routes, such as seeding, need a code too.
- A session that has only the password can still act as a customer: see the person's own orders
  and list their sessions.
  *Amended by #593, 2026-12-26:* it could also change the password and end sessions, and so shut the
  person out. Both now answer 403 `second_factor_required`; the storefront's password and devices
  pages ask for the code (`POST /me/second-factor/verify`), and that session then has the staff
  lifetime. An account without a second factor has no code to give and is not asked.
- Someone who knows the password can use up the 5 attempts and keep the person from passing for 15
  minutes. The warning shows it, and a new password stops it, set from a session that passed the code
  or through an emailed reset link.
- Guessing: 5 tries per 15 minutes with 3 valid codes in a million is about a 0.14% chance per day
  of trying without a pause, with a warning in the log the whole time.
- TOTP does not stop a fake page that passes the code on at once. Passkeys would; see below.
- Losing `SECOND_FACTOR_KEY` makes every secret unreadable: a code from the app then fails
  with 500. Each person signs in with a recovery code and moves to a new phone, or has the second
  factor removed. The key belongs in the secrets backup.
- The session lookup joins one more table, by a unique index.

## Alternatives considered

- **Passkeys (WebAuthn):** resist phishing and are easier to use, but need a library, a browser
  flow bound to the admin's domain, and a fallback for lost devices. The session check and the
  recovery codes here would stay the same, so they can be added later.
- **Codes by SMS or email:** SMS needs a vendor we have not chosen (#344) and can be hijacked by a
  SIM swap. Email is where password resets go, so one stolen mailbox would open everything.
- **A login that returns no session until the code is entered:** a second kind of token and a
  changed login contract for both apps, for the same protection.
- **Reusing `ORDER_TOKEN_KEY`:** one secret less, but one leak would expose both.
- **The QR code from the API, or typed keys only:** the admin app draws it in the browser with
  `qrcode.react` (no dependencies of its own), so the key goes into no image URL or cache. Typing 32
  characters by hand stays possible.
- **A library (`otplib`):** maintained, but the algorithm is small, fixed and has published test
  values.
