# Have I Been Pwned: Pwned Passwords range API

Source: https://haveibeenpwned.com/API/v3 (section "Pwned Passwords") and
https://haveibeenpwned.com/Passwords, read on 2026-12-01. The page shows no version or date
for the range API; v3 is "presently the current version". Short quotes below are verbatim.

Used by `apps/api/src/users/breached-passwords.ts` (ADR 0012: new passwords are rejected when
they appear in a known breach).

## Request

- `GET https://api.pwnedpasswords.com/range/{first 5 SHA-1 chars}`
- The prefix is the first 5 hex characters of the SHA-1 of the UTF-8 password, "not
  case-sensitive". There are 16^5 prefixes, `00000` to `FFFFF`.
- Only the prefix leaves our server (k-anonymity); the full hash never does.
- HTTPS only (HTTP gets a 301); TLS 1.2 or 1.3.
- `?mode=ntlm` switches to NTLM hashes; we do not use it.

### Headers

- `Add-Padding: true`: "Pads out responses to ensure all results contain a random number of
  records between 800 and 1,000." Without it, the response size could reveal the prefix to
  someone watching encrypted traffic. "Padded entries always have a password count of 0 and
  can be discarded once received."
- No API key: "The Pwned Passwords API is freely accessible without the need for a
  subscription and API key."
- User-Agent: not required for this endpoint, but "identifying your application is
  recommended". We send a generic `shop-api`, not the shop's or a person's name.

## Response

- Always HTTP 200: "there is no circumstance in which the API should return HTTP 404."
- One `SUFFIX:COUNT` per line: the remaining 35 hex characters of the SHA-1 and how often the
  password was seen, e.g. `0018A45C4D1DEF81644B54AB7F969B88D65:1`. The docs' sample is
  uppercase; we compare case-insensitively.
- Line endings for the API are not stated (the downloadable data uses CRLF); we accept LF
  and CRLF.
- "A range search typically returns approximately 800 hash suffixes".

## Limits and terms

- "There is no rate limit on the Pwned Passwords API."
- "there is no licencing or attribution requirements on the Pwned Passwords API".
- No timeout is recommended. We use 2 seconds, and treat a timeout, network error or non-2xx
  response as "not checked" (fail open, ADR 0012), with a warning in the logs.
- The docs advise against checking as the user types; we check only when the password is
  submitted (register, password change).
