# Mailpit HTTP send API (local email catcher)

Sources, all read on 2026-12-15, at tag `v1.34.1` of https://github.com/axllent/mailpit (MIT):

- OpenAPI document: https://github.com/axllent/mailpit/blob/v1.34.1/server/ui/api/v1/openapi.json
  (title "Mailpit API v1"); the send endpoint and its schemas are quoted from it.
- Send handler: https://github.com/axllent/mailpit/blob/v1.34.1/server/apiv1/send.go
- Defaults and flags: https://github.com/axllent/mailpit/blob/v1.34.1/config/config.go,
  https://github.com/axllent/mailpit/blob/v1.34.1/cmd/root.go,
  https://github.com/axllent/mailpit/blob/v1.34.1/server/server.go
- README: https://github.com/axllent/mailpit/blob/v1.34.1/README.md

Will be used in development only: Docker Compose runs Mailpit, and the API's dev email sender
posts to it instead of calling SES (decision 10 in #236; the email ADR in 4b decides). Production
never talks to Mailpit.

**Version:** `v1.34.1` (released 2026-11-30). `v1.35.0` and `v1.35.1` (2026-12-11 and 12-13)
were younger than the project's 7-day rule when this file was written. The image tag in Docker
Compose must match the version read here: `axllent/mailpit:v1.34.1`.

## Ports

From `config.go`: `SMTPListen = "[::]:1025"`, `HTTPListen = "[::]:8025"`. README: "The Mailpit
web UI listens by default on `http://0.0.0.0:8025` and the SMTP port on `0.0.0.0:1025`." The
web UI and the API share port 8025. We use only HTTP; SMTP is not needed.

## Send a message

`POST /api/v1/send` with `Content-Type: application/json`. "Send a message via the HTTP API."

Request (`SendRequest`; only `From` is required):

| Field | Type | Notes |
|---|---|---|
| `From` | `{ Email, Name? }` | "\"From\" recipient" |
| `To` | `[{ Email, Name? }]` | "\"To\" recipients" |
| `Cc` | `[{ Email, Name? }]` | |
| `Bcc` | `string[]` | "Bcc recipients email addresses only" |
| `ReplyTo` | `[{ Email, Name? }]` | "Optional Reply-To recipients" |
| `Subject` | string | |
| `Text` | string | "Message body (text)" |
| `HTML` | string | "Message body (HTML)" |
| `Attachments` | `[{ Content, Filename, ContentType?, ContentID? }]` | `Content` is "Base64-encoded string of the file content" |
| `Headers` | `{ [name]: string }` | "Optional headers in {\"key\":\"value\"} format" |
| `Tags` | `string[]` | "Mailpit tags": shown in the UI, handy for the email kind |

Response `200` (`SendResponse`): `{ "ID": string }`, "Database ID".

Errors are `400`, `413` and `503` with a JSON error body (`JSONError`). From the endpoint
description: "A message (and so a request) which is larger than the maximum message size is
rejected with a 413 response … If too many messages are being sent at once a request waits for
its turn for a few seconds, and then gets a 503 response with a Retry-After header."

The field names differ from SES (`From.Email` vs `FromEmailAddress`, `Text`/`HTML` vs
`Content.Simple.Body`), so the dev sender maps our provider-neutral email to this shape.

## Authentication

None by default. From `server.go`: if `--send-api-auth-accept-any` is set, any credentials are
accepted; if send-API credentials are configured (`--send-api-auth-file`, `MP_SEND_API_AUTH`),
only those are accepted with HTTP Basic auth; otherwise the send API follows the web UI's auth,
which is off unless `--ui-auth-file` is set. Local Docker Compose sets none.

Mailpit logs a warning when it listens on a non-loopback address without `--ui-auth-file` or
`--allowed-hosts`: "the API is reachable from any host that can route to this interface".
Compose should publish 8025 on `127.0.0.1` only, as it does for Postgres and Redis.

## Read messages back (end-to-end tests only)

Read on 2026-12-25 from the document the pinned image serves (`/api/v1/swagger.json`), and tried
against that image. `apps/e2e/tests/shop.ts` uses both (#433 R4).

- `GET /api/v1/search?query=…`: "Returns messages matching a search, sorted by received date
  (descending)." The answer's `messages[]` have `ID`, `Subject`, `To[].Address`. The filters used are
  `to:"…"` and `subject:"…"`.
- `GET /api/v1/message/{ID}`: one message with its `Text` and `HTML`.
- `GET /livez` answers 200 once the server runs.

## Not used

SMTP (port 1025), webhooks, relay to a real SMTP server, POP3,
chaos testing.

## Unclear in the docs

Nothing open. Integration tests mock SES; only the end-to-end tests run Mailpit.
