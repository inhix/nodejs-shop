# 0035. Popular searches without knowing who searched

- Status: Accepted
- Date: 2026-12-23

## Context

The search panel shows "Часто шукають" (#344, #395): what many customers search for. That needs
counting searches, and a search text can be personal: people paste phone numbers, emails and order
numbers into search fields. Whatever is shown is also public, so one person must not be able to
put a text of their own there.

## Decision

**We count texts, not people.** `search_counts` has one row per day, language and text with a
number. No customer, IP address, session or time of day is stored with it. Rows are deleted after
90 days.

**What counts.** The first page of `GET /store/products` with a `q` that found something. Text is
trimmed and lower-cased, so letter case makes no second row. Never counted: text with `@`, a link,
6 or more digits (phones, order numbers) or no letters, and text longer than 60 characters.

**What is shown.** At least 5 searches in the last 30 days, at most 5 texts in the empty panel and
3 while typing, per language. Until there are enough, nothing is shown.

**One visitor counts once per text in 24 hours.** Redis keeps a code for that long: an HMAC of the
IP address (an IPv6 one by its /64, as in ADR 0014) together with the language and the text. The
key is derived from `ORDER_TOKEN_KEY` and is never in Redis or the database, so a code cannot be
turned back into an address, and two codes do not show that one visitor made both. At most 30
texts an hour count per IP address.

**Counting never affects searching.** The answer does not wait for it, and its errors are only
logged, without the text. Without Redis nothing is counted, as repeats could not be told.

**Staff can hide a text**, in both languages: `/admin/searches`, with `catalog:write` and audited.

## Consequences

- Names and addresses cannot be recognised as such. They would need 5 visitors and a match in the
  catalog to be shown, and are deleted after 90 days in any case.
- Customers behind one address (an office, a mobile operator) count as one visitor, so numbers are
  low rather than inflated.
- Someone with 5 or more addresses can still push a text that finds something. Staff hide it.
- Typos that find something may become popular; staff hide those too.
- Rotating `ORDER_TOKEN_KEY` lets a visitor's search count twice that day. Harmless.
- The privacy policy says what is counted and for how long.

## Alternatives considered

- **An analytics service:** sends customers' searches to a third party and usually needs cookie
  consent.
- **A row per search with a hashed visitor:** more exact and allows other reports, but keeps a
  history of what each visitor searched for.
- **A list written by staff:** no data needed, but it goes stale. Possible later for a shop with
  too few searches.
- **A plain hash of the IP address:** there are few enough IPv4 addresses to try them all.
