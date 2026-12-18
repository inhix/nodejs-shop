# @shop/storefront

Customer-facing Next.js app (App Router). It only renders UI and calls the API through
`@shop/api-client`; no business logic lives here. See ADR 0008.

## Run

```sh
pnpm infra:up                          # repo root; the API needs Postgres and Redis
pnpm --filter @shop/api dev            # API on http://127.0.0.1:3000
pnpm --filter @shop/storefront dev     # storefront on http://127.0.0.1:3001
pnpm --filter @shop/storefront test
```

The dev server loads the repo root `.env`. Production builds and the Docker image never read
a `.env` file.

## Configuration

Validated with Zod when the server starts (`src/instrumentation.ts`). On invalid values the
process prints the variable names (never the values) and exits with code 1.

| Variable          | Required | Notes                                                                            |
| ----------------- | -------- | -------------------------------------------------------------------------------- |
| `API_URL`         | yes      | `http(s)://` URL of the API, used on the server only                             |
| `STOREFRONT_PORT` | no       | Dev server port, default `3001`. Root `pnpm dev` sets it (and `API_URL`) per run |

## Calling the API

- `getApiClient()` (`src/api-client.ts`): the only way to call the API. It forwards the
  browser's IP and sends the session as a bearer token. On `session_expired` it repeats the
  request once as a guest and clears the cookie where cookies are writable (ADR 0012,
  Amendments).
- `src/session/`: the `__Host-session` cookie (httpOnly, Secure, SameSite=Lax, Max-Age from the
  API's `expiresAt`). Set and clear it only in server actions or route handlers.
- `toApiError(error, response)` (`src/api-error/`): Problem Details to
  `{ status, code, requestId, fieldErrors }`; field paths fit React Hook Form's `setError`.
  Codes only; the UI translates them.
- State changes go through server actions. A route handler that changes state calls
  `assertSameOrigin(request)` (`src/csrf/`) first and answers `CrossOriginRequestError` with 403.
- Safari keeps no `Secure` cookie on plain `http://` loopback, so to sign in there run the dev
  server with `--experimental-https`.
- Admin's login PR reuses this design: the session cookie, the client's `fetch`, the error
  mapping and the Origin check, shared rather than copied.

## Endpoints

- `/`: placeholder home page showing whether the API is reachable (rendered per request).
- `GET /health/live`: liveness for the Docker `HEALTHCHECK`, no dependencies.

## Docker

Built from the repo root: `docker build -f apps/storefront/Dockerfile -t shop-storefront .`
Next.js standalone output, non-root `node` user, listens on port 3000 in the container.
