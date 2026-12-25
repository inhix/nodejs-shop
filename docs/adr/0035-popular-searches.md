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

*Amended by #425 (N2), 2026-12-25:* the table's key is the day, language and text. It is an
exception to two rules, "IDs are UUIDv7" and "every table has `created_at` and `updated_at`": all
three columns held the time of a search to the millisecond, and a rare text could then be matched
to an order or a sign-in made seconds later. Nothing needs them: rows are only counted and deleted
by day.

**What counts.** The first page of `GET /store/products` with a `q` that found something. Text is
trimmed and lower-cased, so letter case makes no second row. Never counted: text with `@`, a link,
6 or more digits (phones, order numbers) or no letters, and text longer than 60 characters.

*Amended by #425 (N11), 2026-12-25:* the apostrophes `'`, `’` and `ʼ` are stored as `'`, as search
reads them, so `м’яка` and `м'яка` are one text.

**What is shown.** At least 5 searches in the last 30 days, at most 5 texts in the empty panel and
3 while typing, per language. Until there are enough, nothing is shown.

*Amended by #425 (N3), 2026-12-25:* and only texts whose every word is in the catalog: a whole word
of the name, description or slug of an active product, or of a category's name or slug, in either
language. Finding something is not enough, because search tolerates typos: "льон натуральний фуфло"
found a fabric. Checked when texts are shown, not when they are counted, so it also covers older
counts, and a text appears or disappears with the catalog.

**One visitor counts once per text in 30 days.** Redis keeps a code for that long: an HMAC of the
IP address (an IPv6 one by its /64, as in ADR 0014) together with the language and the text. The
key is derived from `ORDER_TOKEN_KEY` and is never in Redis or the database, so a code cannot be
turned back into an address, and two codes do not show that one visitor made both. At most 30
texts an hour count per IP address.

*Amended by #425 (N3, N5), 2026-12-25:* it was 24 hours, so one visitor searching once a day for 5
days made a text popular. A code now lasts until the day it was counted on is no longer used. It
expires at midnight (UTC), so that its expiry does not tell the time of the search. The hourly
limit is checked before a code is stored; a repeated text does not use it up.

*Amended by #425 (N15), 2026-12-25:* the hourly limit's Redis key holds such a code too, not the
address: for an hour it told which addresses had searched, next to the counts. In memory, while Redis
is down, it is the same code.

**Counting never affects searching.** The answer does not wait for it, and its errors are only
logged, without the text. Without Redis nothing is counted, as repeats could not be told.

**Staff can hide a text**, in both languages: `/admin/searches`, with `catalog:write` and audited.

*Amended by #425 (N3), 2026-12-25:* a hidden text also hides its other spellings: letter case,
apostrophes and punctuation make no difference ("льон синій" also hides "льон синій!" and
"льон-синій"). Showing it again shows them all.

## Consequences

- Names and addresses cannot be recognised as such. They would need 5 visitors and every word in
  the catalog to be shown, and are deleted after 90 days in any case.
- Customers behind one address (an office, a mobile operator) count as one visitor, so numbers are
  low rather than inflated.
- Someone with 5 or more addresses, or whose address changes, can still push a text, but only one
  made of the catalog's own words. Staff hide it.
- Typos are not shown, and neither are word forms, SKUs or numbers that the catalog's texts do not
  contain ("льон 150" needs a text with 150). The list is shorter rather than wrong.
- Hiding "льон!" hides "льон" too.
- Rotating `ORDER_TOKEN_KEY`, or losing Redis's data, lets a visitor's search count twice within
  the 30 days. Harmless.
- Redis holds more codes than when they lasted a day. A code is about 100 bytes, and the hourly
  limit allows one address at most 21,600 of them in 30 days, about 2 MB.
- The privacy policy says what is counted and for how long.

## Alternatives considered

- **An analytics service:** sends customers' searches to a third party and usually needs cookie
  consent.
- **A row per search with a hashed visitor:** more exact and allows other reports, but keeps a
  history of what each visitor searched for.
- **A list written by staff:** no data needed, but it goes stale. Possible later for a shop with
  too few searches.
- **A plain hash of the IP address:** there are few enough IPv4 addresses to try them all.
