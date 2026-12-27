# Umami: receiving visits

Read on 2026-12-27, at tag `v3.5.1` (released 2026-12-02, MIT) of https://github.com/umami-software/umami,
from the code itself:

- `src/app/api/send/route.ts` and `request-schema.ts`: the endpoint and its fields
- `src/lib/detect.ts`, `ip.ts`, `collection-session.ts`, `crypto.ts`: how a visitor is recognised
- `prisma/schema.prisma`: what is stored
- `docker-compose.yml`, `scripts/check-db.js`, `src/lib/config.ts`: how it runs

The image in `docker-compose.yml` must match this version: `ghcr.io/umami-software/umami:3.5.1`.

## Send a visit or a step

`POST /api/send`, JSON, no sign-in:

```json
{ "type": "event", "payload": { "website": "<site ID>", "hostname": "shop.example", "url": "/catalog" } }
```

| Field of `payload` | Notes |
|---|---|
| `website` | UUID of the site in Umami; an unknown one is answered with 400 "Website not found." |
| `url` | Path or address. Umami stores the path **with its `#…`** and the query, so we send neither, except `utm_*` |
| `name` | With it the entry is an event (our steps), without it a page view. Stored up to 50 characters; must not start with `=`, `+`, `-`, `@` |
| `referrer` | Address or path; stored as site, path and query. We send only the site |
| `userAgent`, `ip` | Used instead of the request's own, so a server can report for a visitor |
| `title`, `screen`, `language`, `data`, `tag`, `id` | We do not send them |

Answers: 200 with `{ cache, sessionId, visitId }`; 200 with `{ "beep": "boop" }` when the `userAgent` is a
known bot's, and then nothing is counted; 400 for a wrong field.

## What is stored

- **Not the IP address.** There is no column for it. It gives an approximate country, region and city, and
  goes into the session's ID: a hash of site, IP, browser, a value that changes with the month
  (`SALT_ROTATION`, `month` by default) and `APP_SECRET`.
- With a session: browser, system, kind of device, country, region, city.
- With an entry: path, query, `utm_*`, referring site, name, time.
- No cookies: this endpoint sets none, and we do not load Umami's script.
- A visit ends after 30 minutes without a new entry, or when the hour of its start and `cache` say so. We do
  not send `cache` back, so a visit that crosses a full hour counts as two; visitors and steps are not
  affected.

Umami itself deletes nothing after a time.

## Running it

- PostgreSQL 12.14 or newer; the database must exist, the tables are made at every start.
- `DATABASE_URL`, `APP_SECRET` (whoever has it can sign in as anybody). `DISABLE_TELEMETRY`, `DISABLE_UPDATES`:
  do not contact Umami's makers.
- `GET /api/heartbeat` answers 200 once it runs.
- The first sign-in is `admin` / `umami`: change it at once.
- Ukrainian is among its languages (`public/intl/messages/uk-UA.json`).
