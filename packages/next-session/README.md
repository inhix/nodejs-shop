# @shop/next-session

The Next.js side of the API session (ADR 0012), shared by the storefront and the admin so both
follow one set of cookie rules. Server code only, except where noted. No UI.

| Import                               | What it does                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `@shop/next-session/session`         | `getSessionToken`, `setSession`, `clearSession`, `dropExpiredSession`: the `__Host-session` cookie in server components and actions |
| `@shop/next-session/session-cookie`  | Cookie names and `Set-Cookie` values (`sessionCookies`, `clearedSessionCookies`); safe in client components                         |
| `@shop/next-session/session-fetch`   | `sessionFetch`: the API client's `fetch`, with the bearer token and one guest retry on `session_expired`                            |
| `@shop/next-session/session-refresh` | `refreshSession(request, response, apiUrl)`: the proxy's sliding refresh (`__Host-session-check`)                                   |
| `@shop/next-session/api-error`       | `toApiError`: Problem Details to `{ status, code, fieldErrors }`; `retryAfterMinutes`; safe in client components                    |
| `@shop/next-session/api-result`      | `load(schema, call)`: one API call, its answer parsed with the contract's schema                                                    |
| `@shop/next-session/next-path`       | `safeNextPath`: a `?next=` value only when it is a path on this site (no open redirect)                                             |
| `@shop/next-session/same-origin`     | `assertSameOrigin`: the `Origin` check for route handlers that change state                                                         |

One entry point per module, so a client component that imports a cookie name does not pull
`next/headers` or `server-only` into the browser bundle. Each app passes its own `API_URL`;
nothing here reads the environment.

## Build

Like `@shop/ui`, compiled with `tsc` to `dist/`; Turbo builds it before the apps. Imports of
Next.js modules carry the `.js` extension (`next/headers.js`): Next has no `exports` map, and
the package is compiled for Node's module resolution. Tests stub `server-only` as the apps do.
