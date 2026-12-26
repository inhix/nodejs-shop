# 0028. Storefront state: cookies, server actions and route handlers

- Status: Accepted
- Date: 2026-12-20

## Context

The storefront so far only reads public data (catalog, product pages) and keeps one piece of
state, the API session in an httpOnly `__Host-session` cookie (ADR 0012, #287). Phase 5 adds
pages that hold state for a visitor and change things in the API (#307):

- **The guest cart.** The API answers a new guest cart's token once, as `cartToken`, and wants
  it back as `X-Cart-Token` on every cart call and on checkout. A guest cart lives 30 days after
  its last change (`GUEST_CART_LIFETIME_MS`).
- **Guest orders.** Checkout answers a guest order's token once, as `accessToken`; the order is
  read, cancelled, switched to cash on delivery or paid again with it as `X-Order-Token`
  (`docs/api-conventions.md`). The API's own links to the order (the order emails) carry it in
  the fragment, `/orders/{id}#token=…`, so it never reaches a server log. The bank's return URL
  is `/orders/{id}?from=bank` without it (#334).
- **Changes:** adding to the cart, signing in, placing an order, starting a payment, cancelling.
- **Search as you type** for Nova Poshta cities and branches at checkout, read many times per
  visit.

All of these tokens are bearer secrets: whoever has one can act on the cart or order. The API's
URL is server-only (`API_URL`, ADR 0008); the browser never calls the API directly.

## Decision

### Tokens live in httpOnly cookies set by the storefront server

- **Guest cart:** `__Host-cart` holds the cart token. httpOnly, Secure, SameSite=Lax, path `/`,
  Max-Age 30 days, set again by every cart change so it lives as long as the API's cart. Sent as
  `X-Cart-Token` by `getApiClient()`. Cleared when the API no longer knows the cart (it answers
  as for no token) and after the cart is merged into a customer's on sign-in.
- **Guest orders:** `__Host-orders` holds the last 10 guest orders' `orderId` and token pairs
  (UUIDs and base64url tokens need no escaping; about 850 bytes at most). Same attributes,
  Max-Age 30 days from the last write; the oldest pair is dropped when an eleventh is added. It
  is written:
  - by the place-order server action, from checkout's `accessToken`;
  - by the order page, when it opens with `#token=`: a client component reads the fragment,
    hands it to a server action, which keeps it only if the API opens the order with it, and
    the page then replaces the URL without the fragment, so the token leaves the address bar
    and the browser history.

  The order page sends the pair's token as `X-Order-Token`. Without one (another browser, an
  expired cookie) a guest sees "open the link in your order email" (#236, C3). Signed-in
  customers read their orders through the session (`/me/orders/{id}`) and need no pair.
- **Validation:** a cookie is read through the contracts' schemas (`secretTokenSchema`, UUIDs);
  a malformed cookie counts as none, as the API does with malformed tokens.
- **Set and cleared only in server actions and route handlers**, as for the session cookie.

### Every change is a server action

- Adding to the cart, changing a quantity, signing in and out, placing an order, starting a
  payment, cancelling, switching to cash on delivery and "order again" are server actions.
  Next.js checks a server action's `Origin` against the host itself; route handlers that change
  state keep calling `assertSameOrigin` (#287).
- Forms that can work without JavaScript do: add to cart, quantities, sign in, register. They
  are plain `<form action={serverAction}>`, enhanced on the client where it helps.
- Each action returns the API's error as `toApiError` gives it (codes and field paths), and the
  page translates the code.

### Route handlers only for search as you type

- The city and branch search at checkout calls two `GET` route handlers, outside the `[locale]`
  pages and excluded from locale routing as `/health` is. They take the query, validate it with
  the contracts' schemas, call the API with `getApiClient()` (so the API rate-limits the visitor's
  IP, not the storefront's, ADR 0024) and answer with `Cache-Control: private, max-age=300`: the
  directory changes once a night, and a visitor's repeated keystrokes are answered by the
  browser.
- No other route handlers for page data: pages are server components that read the API
  themselves.

## Consequences

- No token is ever readable by the page's scripts, so cross-site scripting cannot steal a cart
  or an order. The same rule as the session cookie: one pattern for reviewers to check.
- Pages that read these cookies render per request. The cached pages (catalog, product,
  ADR 0008 Amendments) do not read them: the cart badge and the "add to cart" result are their
  own per-request parts.
- A guest who checks out on a phone and opens the bank's return page on another device sees
  "use the link in your email"; the email link stores the token in that browser too.
- The order cookie forgets the eleventh-oldest guest order on that browser; its email link
  still opens it.
- The checkout and cart work with JavaScript off where it is cheap; the city and branch picker
  needs JavaScript, with the order email and the cart preserved if it fails.

## Alternatives considered

- **`localStorage` for the tokens:** simple and per-browser, but any script on the page can read
  it, and pages that need the token could only render in the browser, after a second round trip.
- **Tokens in the URL (`/orders/{id}?token=`):** survives a change of device, but the token ends
  up in server and proxy logs, the browser history and the `Referer` header. The API chose
  the fragment to avoid that (ADR 0023).
- **One signed cookie with all guest state (cart and orders together):** fewer cookies, but a
  signing key to manage in the storefront and a larger cookie on every request; the tokens are
  already unguessable secrets, so signing adds nothing.
- **Route handlers and browser `fetch` for every change:** a familiar SPA style, but every form
  needs JavaScript, and each handler must repeat the Origin check that server actions get from
  Next.js.
- **Calling the API from the browser** with a public API URL and CORS: removes a hop, but the
  tokens would have to be readable by scripts, and the API would need CORS and cookie handling
  for a second origin.

## Amendments

### The header's cart count (2026-12-20, #312)

The header shows how many items the cart holds on every page, cached ones included. Reading
`__Host-cart` while the shared layout renders would render every page per request and end the
product pages' ISR (ADR 0008, Amendments), so:

- **The cart actions also write a `__Host-cart-count` cookie** holding only the total quantity (2 + 1
  shows 3). Same attributes as `__Host-cart` except that it is not httpOnly, and the same 30
  days. A signed-in customer's actions write only this cookie: their cart follows the session.
- **The header's cart link is a client component** that reads it from `document.cookie`
  (`useSyncExternalStore`). The server renders the link without a number, so a cached page is
  the same for everyone. The count is read again after a cart form's change and when the page
  comes back into view. This is the "read the data on the client" option of Next's guide on
  keeping pages static (`keeping-pages-static.md`), whose example is this cart count.
- **It is a display hint, never data:** a script can read or change it, and nothing reads it on
  the server. It can lag when the cart changes elsewhere (another device of a signed-in
  customer, a line going off sale) until the next cart action writes it again. The cart page
  always shows the API's cart.
- **Alternatives:** Next 16's Cache Components (partial prerendering) would render the count
  per request inside a cached page, but it removes the `revalidate` segment config the product
  page uses, so it would mean moving the product page's caching to `use cache` first; a request
  to the server for the count on every page view costs one API call per view.

### Signing in, and the header's signed-in hint (2026-12-20, #314)

- **A readable `__Host-signed-in=1` cookie** tells the header to show "Мій кабінет" and "Вийти"
  instead of "Увійти", by the same reasoning as `__Host-cart-count`. It holds no name or ID. It is
  written and cleared with the session cookies (`sessionCookies()` / `clearedSessionCookies()`),
  so sign-in, the proxy's sliding refresh and an expired session all keep it in step. The name
  is shown only on `/account`, which renders per request. Without scripts, the header shows one
  link to `/account`, which sends a guest on to sign in.
- **The header reads both hints again on every navigation** and on the Cookie Store API's
  `change` event where the browser has it: sign-in and sign-out redirect inside the app, without
  a page load.
- **Sign-in merges the guest cart** with the new session (`POST /me/cart/merge`), then removes
  `__Host-cart`; without a guest cart it reads the account's cart for the count. A failed merge
  never blocks signing in: the guest cookie stays, and the next sign-in merges it (the API makes
  a repeat safe). Sign-out clears the session cookies, the hint and the count, even when the API
  cannot be reached; the cart stays with the account.
- **`?next=`** is followed only when it is a path whose URL keeps this site's origin, so the
  sign-in link cannot redirect to another site; otherwise `/account`.
- **The page's language travels in the form** (`locale`, checked with `localeSchema`, `uk`
  otherwise): Next.js does not let a server action read the route's locale (`next/root-params`),
  and the redirect after sign-in or sign-out must keep it.

### Tokens in emailed links: reset and verification (2026-12-20, #316)

The API emails `/reset-password#token=…` and `/verify-email#token=…` (ADR 0012 Amendments,
ADR 0023): the token sits in the fragment, which browsers never send, so it reaches no server
log, and no server can read it either.

- **The page reads it in the browser** after hydration and removes the fragment at once
  (`history.replaceState`), so the token is not left in the address bar or the history. It goes
  to a server action as an argument or a hidden field, and the action checks it with the
  contract before calling the API. Nothing stores it: it is used once.
- **The verification link confirms on its own** once the page has the token, with no extra click.
  Only in the account it was sent for (#476 U1): a visitor without a session, or in another
  account, is asked to sign in, and `/login?next=/verify-email` brings them back to finish.
  Meanwhile the token is kept in `sessionStorage` (this tab only) and removed as it is read: alone
  it confirms nothing. Those who do not know the password are pointed to the password reset, which
  confirms the email too. A mail scanner has no session, so it can no longer confirm anything.
  Run once per page even in development, where React runs effects twice.
- **Without JavaScript** the token never reaches the server, so these pages say JavaScript is
  needed. The reset request form (email only) still works without it. This is the price of
  keeping tokens out of server logs; putting them in the query string was rejected in ADR 0023.
- **After a reset** the API has ended every session of the user and signs no one in (OWASP), so
  the action also clears this browser's session cookies, the hint and the cart count, then goes
  to `/login?reset=1` with a note.
- **The "confirm your email" notice** is only on `/account`, which renders per request: customers
  may order unconfirmed, so a banner on every page would need another hint cookie for little use.

### The checkout's search endpoints (2026-12-21, #326)

The route handlers for search as you type are `GET /api/delivery/cities` and
`GET /api/delivery/points`, under `/api/`, which the proxy's matcher leaves out of locale
routing like `/health`. They pass the contract's query on unchanged, answer the API's JSON with
`Cache-Control: private, max-age=300`, and answer errors as `{ code }` with `no-store`: the
API's status for a refusal, 503 when it cannot be reached, 502 when its answer breaks the
contract (never a 2xx carrying an error). The browser asks after a 250 ms pause, from two
letters for cities.

### Placing an order (2026-12-21, #328)

- **`__Host-orders` in practice:** the place-order action keeps checkout's `accessToken` for a
  guest (`id.token` pairs, comma-separated, the newest 10, 30 days from the last write); the
  order page sends it as `X-Order-Token`. Signed-in customers' orders are read through the
  session (`/me/orders/{id}`); a guest order placed before signing in still opens with the
  cookie, until they sign out, which clears it (#593): the link in the email still works. Reading
  the fragment of the email's link came with the full order page (#334, below).
- **LiqPay's checkout is a posted form** (docs/vendor/liqpay), so the action returns its fields
  and the page posts them at once. The pages' `form-action` allows the origins in the new
  storefront setting `PAYMENT_FORM_ORIGINS` (LiqPay's own by default; the fake providers' when
  testing locally), built at run time like the image origins (ADR 0027). monobank's page is a
  plain redirect from the action.
- **Checkout does not redirect on the server when the cart is empty.** Placing an order empties
  the cart and writes cookies, and Next.js then renders the current page again in the same
  answer. A server redirect there sent the browser to the cart before LiqPay's form could be
  posted (found in the browser run). The form component now stays mounted, posts a pending
  provider form first, and otherwise sends a visitor with an empty or unready cart to the cart
  from the browser. When the action itself redirects (monobank, cash on delivery), Next.js
  navigates without rendering the page again.
  *Amended by #430 (P15), 2026-12-25:* a visitor whose session ended during checkout is asked to
  sign in again instead: the cart is empty only because it stayed with the account. The form
  remembers whether it opened with a session; a page opened with a session the API no longer
  takes says so too. If the proxy has already removed that cookie, the visitor is a guest.
  `cart_empty` renders the page again, so that the form can tell.
- **Radios are uncontrolled (`defaultChecked`).** React resets a form after its action; a
  controlled radio came back unticked after a refusal, so the customer had to choose the
  payment and point again. An uncontrolled radio is reset to the choice the page last
  rendered. Text fields keep their values the same way, from the values the action returns.

### The full order page (2026-12-22, #334)

- **The email's link:** `OrderEmailLink` reads `#token=` once (a ref guards React's double
  effects in development) and hands it to `openOrderFromLink`, which keeps the pair only if the
  API opens the order with it. Then the page loads the address without the fragment with
  `location.replace`. Not `history.replaceState` plus a router refresh: the action's answer
  re-renders the page under the address the router knew, and that put the token back in the
  address bar. A browser that already opens the order only drops the fragment, with no action.
  A wrong token is removed from the address too, and the page says the link does not match.
  *Amended by #430 (P7), 2026-12-25:* only a 404 from the API makes a link wrong. After an outage
  or a rate limit the token stays in the address (the fragment is never sent anywhere), and the
  page offers to try again; a reload works too.
- **Order changes send the guest token whenever this browser has one,** for a signed-in
  customer too: the API accepts the session and the token together, and a guest order placed
  before signing in is reachable only by its token.
- **Waiting for the bank:** the API now returns customers to `?from=bank` (ADR 0019
  Amendments), because an open payment page and one just paid both read as `not_started` until
  the provider's webhook arrives. A storefront cookie set when the payment starts was the other
  option: setting it re-renders the order page during LiqPay's posted form, which unmounted the
  form. The page refreshes itself every 3 s for up to a minute, with the actions hidden, then
  drops `from` from the address so a reload does not wait again. *Amended by #430 (P16),
  2026-12-25:* with `from=bank`, a check that fails keeps the page checking; it no longer ends there.
- **Back from the bank's page** lands on checkout with the cart already emptied. When the cart
  is empty and the visitor's newest order (the account's newest, or the newest pair in
  `__Host-orders`) still waits for its card payment, the form sends them to that order, not to
  the cart. It is decided in the form, like the way back to the cart, so LiqPay's posted form
  still leaves first.
- **"Купити знову"** adds the order's lines one by one into the same cart (a new guest cart's
  token is used for the following lines) and writes the cart cookies as the cart actions do.
  *Amended by #430 (P14) and #433 (R8), 2026-12-25:* the cart's address carries how many lines
  were not added for each reason (`skipped`: off sale, `length`: the fabric's minimum or step
  changed, `busy`: no proper answer; since #579 also `stock`: not that much in stock, and
  `limit`: the cart cannot hold that much), and the page explains each.

### The header's categories (2026-12-22, #349)

The phone menu lists the categories, and the header is on every page, static and cached ones
included, so the layout cannot read them while it renders. A third read-only route handler,
`GET /api/categories?locale=uk|en`, answers the API's category list, and the menu asks for it
when it first opens. Unlike the checkout's search it uses the cached public client (the list is
the same for everyone and depends on no visitor) and answers with
`Cache-Control: public, max-age=300`. Errors are codes only and `no-store`, as in the checkout's
handlers. The search dropdown (D2b, #346) will use the same handler.

Signing out left the header in the same change: it is in the account pages' menu and the phone
menu.

### Recent searches (2026-12-22, #351)

The header's search panel shows the visitor's last five searches. They are kept in the browser's
`localStorage` (`recent-searches`), never in a cookie or on the server: only the panel reads them,
they need not travel with any request, and nothing about them is personal enough to protect
against the page's own scripts. A broken, edited or unavailable storage reads as an empty list.
The privacy text says so (Cookies section).

### More catalog products (2026-12-22, #359)

"Показати ще" under the catalog appends the next page in the browser. A fourth read-only route
handler, `GET /api/products`, takes the catalog's own query (`locale`, `category`, `q`, prices in
hryvnias, `inStock`, `sort`, and a required `cursor`), reads it with `parseCatalogParams` like
the page, and refuses a value the page would silently drop (400), since the answer must continue
the list on the screen. It calls the API with `getApiClient()`, as the catalog page does, and
answers `{ items, nextCursor }` with `Cache-Control: private, max-age=60`; errors are codes only
and `no-store`. Without JavaScript the button is a link to the next page. The address does not
change, so a reload starts from the first page.
