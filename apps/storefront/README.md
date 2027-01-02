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

| Variable                    | Required | Notes                                                                                                       |
| --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `API_URL`                   | yes      | `http(s)://` URL of the API, used on the server only                                                        |
| `ASSETS_BASE_URL`           | yes      | Same value as the API's; pages may load images from its origin (ADR 0027); https once indexable             |
| `STOREFRONT_URL`            | yes      | The shop's public address, same value as the API's; an origin without a path                                |
| `STOREFRONT_INDEXABLE`      | no       | `true` lets search engines index the shop; off by default                                                   |
| `STOREFRONT_REFRESH_SECRET` | no       | Same value as the worker's, 32+ characters: staff's changes show at once (#643); unset, within five minutes |
| `SELLER_*`                  | no       | The seller's details on the legal pages; all required once `STOREFRONT_INDEXABLE=true`                      |
| `PAYMENT_FORM_ORIGINS`      | no       | Comma-separated origins a payment form may be posted to (LiqPay); default `https://www.liqpay.ua`           |
| `STOREFRONT_PORT`           | no       | Dev server port, default `3001`. Root `pnpm dev` sets it (and `API_URL`) per run                            |

## Calling the API

- `getApiClient()` (`src/api-client.ts`): the client for everything that depends on the
  visitor. It forwards the browser's IP and sends the session as a bearer token. On
  `session_expired` it repeats the request once as a guest and clears the cookie where cookies
  are writable (ADR 0012, Amendments). It reads the request's headers, so its pages render per
  request.
- `getPublicApiClient()` (`src/public-api-client.ts`): for public data that is the same for
  everyone, on pages Next.js keeps (the product page). It reads no headers or cookies and Next.js
  caches its answers for five minutes, so its pages can be static and regenerated (ISR). The API
  counts these calls against this server's IP, not the visitor's (ADR 0008, Amendments).
- `getKeptApiClient()` (`src/kept-api-client.ts`): the same data on what renders per request (the
  home page, the header's categories and popular searches). It keeps answers itself for five
  minutes. Both go on with the last good answer while the API is down.
- `POST /api/refresh` (`src/shop-refresh.ts`): the worker says which products or categories staff
  changed, and both clients forget those answers before the five minutes are over (#643).
- `src/session/`: the `__Host-session` cookie (httpOnly, Secure, SameSite=Lax, Max-Age from the
  API's `expiresAt`). Set and clear it only in server actions or route handlers.
- `toApiError(error, response)` (`src/api-error/`): Problem Details to
  `{ status, code, requestId, fieldErrors }`; field paths name the form's fields.
  Codes only; the UI translates them.
- `src/cart/`: the guest cart's token in the httpOnly `__Host-cart` cookie (30 days, renewed by
  every change, sent as `X-Cart-Token`), and the item count in a readable `__Host-cart-count` cookie
  that the header's cart link reads in the browser, so cached pages stay cached (ADR 0028).
- `__Host-signed-in`: a readable `1`, written and cleared with the session cookies, so the header can
  show the account links on cached pages (ADR 0028). Never trusted on the server.
- Server actions cannot read the route's locale (`next/root-params`): forms send it in a hidden
  `locale` field.
- State changes go through server actions. A route handler that changes state calls
  `assertSameOrigin(request)` (`src/csrf/`) first and answers `CrossOriginRequestError` with 403.
- Safari keeps no `Secure` cookie on plain `http://` loopback, so to sign in there run the dev
  server with `--experimental-https`.
- Admin's login PR reuses this design: the session cookie, the client's `fetch`, the error
  mapping and the Origin check, shared rather than copied.

## Languages

Ukrainian is the default and has no URL prefix; English is under `/en`, Russian under `/ru`
(ADR 0025, ADR 0052). Locale
routing runs in `src/proxy.ts` with next-intl; `/uk/...` redirects to the unprefixed URL.

- Text lives in `messages/{uk,en,ru}.json`. Add a key to all three: `uk.json` types `t(...)`, so an
  unknown key or one missing from a translation fails `pnpm typecheck`, and `messages.spec.ts` fails on
  a key that exists only in a translation.
- Link with `Link` from `src/i18n/navigation.ts`, not `next/link`: it adds `/en` or `/ru` when needed.
- Server components read text with `getTranslations` or `useTranslations`; client components
  with `useTranslations` (the layout passes the messages to them).

## UI

Components and the theme come from `@shop/ui` (shadcn/ui, see its README). `src/app/globals.css`
imports Tailwind and then `@shop/ui/styles.css`. Format money with `formatMoney` from `@shop/ui`.

## Endpoints

- `/` and `/en` (#338): the home page: the hero with the 6 newest products, the categories, up
  to 8 popular fabrics (#408; the next newest products while fewer than 4 are popular) and the
  printing preview. Rendered per request from the
  public API client's cached answers (`src/seo/public-catalog.ts`). Unknown paths render the
  localized 404 page.
- Search engines (#338, `src/seo/`): every public page (home, catalog, categories, products) has
  a canonical address and `uk`/`en`/`x-default` alternates built from `STOREFRONT_URL`; catalog
  pages with a search, filter, sort or cursor are `noindex, follow`; category and product pages
  have visible breadcrumbs with BreadcrumbList data. `/robots.txt` and `/sitemap.xml` are
  generated per request. Until `STOREFRONT_INDEXABLE=true`, `robots.txt` disallows everything,
  the sitemap is empty and the proxy adds `X-Robots-Tag: noindex, nofollow` to every page.
- `/catalog` and `/catalog/[categorySlug]` (and `/en/...`): the product list, rendered per
  request from `GET /store/categories` and `GET /store/products` (`src/catalog/`). The URL query
  holds the search and filters: `q`, `minPrice`/`maxPrice` in whole hryvnias (sent to the API in
  kopiykas), `inStock=true`, `sort` (`relevance` only with `q`) and the page's `cursor`. Invalid
  values are dropped, never a 500; an invalid price shows a message by its field. Pagination
  only goes forward (the API's cursors do), with a link back to the first page. An unknown
  category is a 404, checked in its layout before `loading.tsx` starts streaming. If the
  categories fail to load, the menu keeps "All products" and says the categories are
  unavailable; the products still show. Product cards
  link to `/product/[slug]` and show the product's first photo in a 4:5 frame (ADR 0027).
- `/product/[slug]` and `/en/product/[slug]`: a product page with a photo gallery (the chosen
  variant's own photos first), its variants (`?variant=<id>` picks one), price, availability
  and the delivery note; an unknown slug is the 404 page.
  Rendered on first visit, then kept for five minutes and made again by the first
  visit after that, which waits for it (ISR, `expireTime`); the
  build renders none and needs no API.
  "Додати в кошик" adds one of the chosen variant through a server action and says so on the
  page; it is disabled for a variant out of stock.
- `/cart` and `/en/cart`: the visitor's cart from `GET /store/cart` (`src/cart/`), rendered per
  request and `noindex`. − / + / remove are small forms posting to server actions, so they work
  without JavaScript; prices, line totals and the subtotal are the API's. A line with fewer
  available, or no longer on sale, says so and is never changed silently. The checkout button
  links to `/checkout` once every line can be ordered.
- `/login` and `/register` (and `/en/...`): sign in and create an account (`src/account/`),
  plain forms posting to server actions, `noindex`. On success the guest cart is merged into the
  customer's and the browser goes to `?next=` (a path on this site only) or `/account`. Errors
  are shown by their field; a wrong email or password always gets one message. Password fields
  have a show/hide toggle (hidden again after a failed submit; absent without JavaScript).
- `/account` and its pages (#314, #336), with a side menu (`src/account/account-nav.tsx`); a
  guest is sent to `/login?next=` the page asked for (`require-account.ts`):
  - `/account`: greeting, email, "confirm your email" with a resend button until it is
    confirmed, the last 3 orders and sign-out.
  - `/account/orders`: the account's orders, 20 a page with a "Показати ще" link (the API's
    cursor in `?cursor=`); each opens `/orders/{id}`. Until the email is verified, a note says
    guest orders with it appear once it is.
  - `/account/password`: current and new password; the API signs out every other device and
    the action keeps the new session it answers for this browser.
  - `/account/devices`: the account's sessions named "Chrome, macOS" from the User-Agent the
    API recorded (`device-name.ts`, common browsers and systems only), "Вийти" on each other
    one and "Вийти на всіх інших пристроях" (one `DELETE` each). The Next.js apps pass the
    browser's User-Agent on to the API for this (`clientHeaders()`, ADR 0024 Amendments).
- `/reset-password` (and `/en/...`): without a token, an email form that always answers "if an
  account exists, a link is on its way" (works without JavaScript); opened from the emailed
  `#token=…` link, a new-password form. On success the browser is signed out too and goes to
  `/login?reset=1`. `/verify-email#token=…` confirms the email as it opens. Both read the token
  in the browser and remove it from the address (ADR 0028, Amendments).
- `/checkout` (and `/en/checkout`, #326, #328): contacts (name and email filled in for a
  signed-in customer), the Nova Poshta city and pickup point, the payment choice from
  `GET /store/checkout/options` (cash on delivery greyed out for a locker), and the cart's
  summary. "Підтвердити замовлення" places the order (`placeOrder`, one `Idempotency-Key` per
  attempt, a new one after any refusal): cash on delivery opens the order; a card order goes to
  the provider (monobank: redirect; LiqPay: a form posted at once, its origin allowed by
  `PAYMENT_FORM_ORIGINS`). Refusals show by their field or above the button; `price_changed`
  shows the new total and refreshes the summary. A discount code (#330) is checked on
  "Застосувати" (`applyDiscount`, with the email and phone when filled in) and shown in the
  summary; the order is placed with it and the discounted total. A code refused at checkout is
  dropped and shown at its field. A guest's order token goes into the httpOnly
  `__Host-orders` cookie (last 10, 30 days). Rendered per request and `noindex`; an empty cart,
  or one with lines that cannot be ordered, is sent back to `/cart?from=checkout` from the
  browser (a link without scripts). An empty cart whose newest order (the account's, or the
  orders cookie's) still waits for its card payment goes to that order instead: Back from the
  bank's page (#334).
- `/orders/[id]` (and `/en/...`, #328, #334): the order's status, payment, items, total, pickup
  point and history (Kyiv time), for its customer (session) or the guest whose browser kept its
  token. What can be done now (`checkout/order-page-rules.ts`): "Оплатити" and "Оплатити при
  отриманні" (to a branch) for a card order waiting for payment; "Скасувати замовлення", which
  asks first, for that or a confirmed cash-on-delivery order; "Купити знову" for a finished
  one, which adds its items at today's prices and opens `/cart?from=reorder` (with `skipped=N`
  for lines the cart refused). The email's `#token=…` link is read by `OrderEmailLink`, kept in
  `__Host-orders` by a server action and removed from the address. The bank sends the customer
  back to `?from=bank`: the page re-checks every 3 s for a minute, actions hidden, then offers
  them again; the return is never taken as payment.
- `/offer`, `/privacy`, `/delivery-payment`, `/returns`, `/contacts` (and `/en/...`, #340): the
  information and legal pages, from Markdown in `content/legal/{uk,en,ru}/` rendered with `marked`
  per request (`src/legal/`). `{{sellerName}}` and the other placeholders are filled in, escaped,
  from the `SELLER_*` settings (optional locally, required once `STOREFRONT_INDEXABLE=true`).
  A page an administrator saved comes from the API instead, and so do the front page's texts and the
  shop's phone, email and hours (ADR 0053); the API reads the first texts at `/api/start-texts`;
  a missing one shows "[буде додано]". The Ukrainian texts are binding; the others say so. The
  texts are **drafts** to be reviewed by the owner or a lawyer before launch (#184); the real shop's own ones come
  from its server (`docs/runbooks/shop-files.md`). The
  standalone build ships the folder through `outputFileTracingIncludes`. A test keeps each
  translation's sections and placeholders in step with the Ukrainian text.
- `GET /api/delivery/cities?q=` and `GET /api/delivery/points?cityId=` (`src/checkout/`): the
  checkout's search as you type. Outside locale routing; the query is checked with the
  contracts, the API is asked with the visitor's IP, answers are `private, max-age=300`, errors
  are `{ code }` and never cached.
- `GET /api/email-frame` (`src/app/api/email-frame/`): the logo, the shop's name in each language and its
  contacts, for the worker's emails to customers (ADR 0062).
- `GET /health/live`: liveness for the Docker `HEALTHCHECK`, no dependencies and no locale
  routing.

## Docker

Built from the repo root: `docker build -f apps/storefront/Dockerfile -t shop-storefront .`
Next.js standalone output, non-root `node` user, listens on port 3000 in the container.
