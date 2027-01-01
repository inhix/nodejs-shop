# 0008. Next.js App Router for the storefront and admin

- Status: Accepted; storefront languages and routing settled by 0025; cached public reads
  added (Amendments)
- Date: 2026-11-25

## Context

Customers need fast, indexable catalog and product pages in Ukrainian and English. Staff
need an internal admin app with tables and forms. All business logic lives in the NestJS
API (ADR 0001); the frontends must not duplicate pricing, stock or order rules. Both apps
are deployed as containers on ECS.

## Decision

Two Next.js apps, `apps/storefront` (customers) and `apps/admin` (staff), on the App Router.

- **Rendering:** server components by default. Pages call the API on the server through
  `@shop/api-client` (ADR 0007). Catalog pages will use static generation with revalidation
  (ISR) in Phase 5.
- **No business logic in the frontends.** They render and call the API; prices and totals
  always come from the API.
- **Config:** server-only variables (no `NEXT_PUBLIC_` prefix) such as `API_URL`, validated
  with Zod at startup in `instrumentation.ts`. On invalid config the process exits, because
  Next.js on its own only logs startup errors and keeps serving 500s. Local development
  loads the repo root `.env` in `next.config.ts` (dev server only).
- **Styling:** Tailwind CSS 4; shadcn/ui and next-intl arrive with the first real pages.
- **Deployment:** `output: 'standalone'`, one Docker image per app, same hardening as the API
  (non-root, no npm, Debian security updates, Trivy gate).
- **Lint:** `@next/eslint-plugin-next` and `eslint-plugin-react-hooks` on top of the shared
  config. `eslint-config-next` is not used because it bundles `eslint-plugin-react`,
  `eslint-plugin-import` and `eslint-plugin-jsx-a11y`, which do not support ESLint 10 yet.

## Consequences

- Two separate apps: the admin can be deployed, scaled, and access-restricted on its own,
  and customer bundles never contain admin code. Some setup is duplicated (two Dockerfiles,
  two configs); shared UI goes into `packages/ui`.
- Server components keep the API URL and future session cookies on the server; the browser
  talks only to the Next.js app.
- **Accessibility lint is missing** until `eslint-plugin-jsx-a11y` supports ESLint 10.
  Accessibility is checked by Playwright + axe end-to-end tests (#342); revisit the lint
  plugin when a compatible release exists.
- Next.js has a fast release cadence and opinionated caching; upgrades need reading release
  notes, and caching behavior must be explicit per page.

## Alternatives considered

- **One Next.js app for customers and staff:** less setup, but admin code and routes would
  ship with the storefront, and access control and scaling could not be separated.
- **React SPA (Vite) for the storefront:** simpler hosting, but no server rendering, so
  worse first load and SEO for catalog pages.
- **Remix / React Router framework, Astro, Nuxt:** viable; Next.js has the largest ecosystem
  and the most familiarity among reviewers, and the brief already chose it.
- **Business logic in Next.js server actions or route handlers:** would split rules between
  two backends and break the single source of truth in the API.

## Amendments

### Cached public reads for catalog pages (2026-12-18)

ADR 0024 made `getApiClient()` read the request's headers to forward the browser's IP, which
renders every page that uses it per request. Catalog data is the same for every visitor, so
those pages use a second client instead.

- **`getPublicApiClient()`** (`apps/storefront/src/public-api-client.ts`) reads no headers or
  cookies, sends no session and no `X-Forwarded-For`, and passes `next: { revalidate: 300 }` to
  `fetch`, so Next.js keeps each answer for five minutes. Only 200 answers are cached. It is for
  data that does not depend on who asks; anything per customer keeps `getApiClient()`.
- **Pages:** the product page (`/product/[slug]`) exports `revalidate = 300` and a
  `generateStaticParams` that returns `[]`: nothing is rendered at build time (the Docker build
  has neither `API_URL` nor an API), each page renders on its first visit, is served from the
  cache after that, and is regenerated in the background at most every five minutes. If
  regenerating fails, the last good page keeps being served. Unknown slugs are a cached 404 for
  the same time.
  *Amended by #432 (Q3), 2026-12-25:* no longer in the background; see "No page older than five
  minutes" below.
- **Five minutes** because a price or stock change should reach the page quickly, while a page
  viewed by many customers should cost the API one request per language per five minutes.
  Checkout always reads current prices and stock from the API, so a stale page cannot charge an
  old price; at worst it shows "in stock" for a variant that sold out minutes ago.
- **The selected variant is `?variant=<id>`, read in the browser** (`useSearchParams` under
  `<Suspense>`), because reading `searchParams` on the server would render the page per request.
  The cached HTML shows the default variant (the first in stock); the browser switches to the
  linked one after loading.
- No Cache Components (`cacheComponents`, `'use cache'`): the app does not enable them yet, and
  `fetch` caching is the documented model without them.

**Rate limits (ADR 0014, 0024).** These requests carry no browser IP, so the API counts them
against the Next.js server's own address, in the same 600-a-minute window per server. Cached
pages cost nothing; only first visits, regenerations and 404s do. Ordinary traffic stays far
below the limit (a full crawl of 1,000 products in two languages is 2,000 requests, spread over
the crawl). The risk is someone requesting many made-up but well-formed slugs: each is a cache
miss, and at 600 a minute the server's window fills, so other uncached product pages answer
with the error page for the rest of that minute, while cached pages keep being served. Slugs
the API would reject are a 404 without a request. Accepted for now, because the damage is
bounded to uncached pages for a minute and the WAF rate rule planned for Phase 8 limits one
client's requests to the storefront itself. If it shows up in practice: give the Next.js
servers' subnets their own, higher limit for `GET /store/*` in the API.

*Amended by #586, 2026-12-26:* no longer accepted, as nothing ended it after the minute. The proxy
(`product-gate.ts`) asks the API about a product address this server has not seen yet as the
visitor, with their `X-Forwarded-For`, so it counts towards the visitor's limit. Only an address
with a product reaches the page and this server's own limit; for others the proxy renders the 404,
and past the limit it answers 429 in plain text. A product is asked about once per server process
(a restart starts again), which adds one API request to its first visit. Without an answer from the
API in 2 seconds the page is rendered as before. *Alternatives:* a limit in the storefront itself,
which would have to pick the visitor's address, a decision ADR 0024 leaves to the API alone; the
higher limit above, which only moves the number.

*Amended by #626, 2026-12-26:* a product is asked about again after five minutes, because its
address may have changed. For a former address the API answers with the product and its current
one, and the proxy redirects there (308). The page itself cannot: it is kept for everyone, and a
kept redirect would loop with a new one once the address is changed back. For the same reason the
redirect is sent with `no-store`. Categories render per request, so their layout redirects; the
proxy gives it the query in a header, as layouts get none.

### No page older than five minutes (#432 Q3, 2026-12-25)

With `revalidate` alone Next.js serves a page past its time once more and refreshes it afterwards.
For a page nobody visited since yesterday, "once more" meant yesterday's price and stock. The same
held for each cached `fetch` on the home page and in the header's menu.

- **Product page:** `expireTime: 300` in `next.config.ts`, the same as `revalidate`. Past it Next.js
  makes the page first and then answers. Its documentation describes `expireTime` only as the
  `Cache-Control` value for CDNs (it no longer allows them `stale-while-revalidate` either); that
  the server itself waits was read in the source of 16.4.6 and checked against a production build
  (again with 16.5.3, #616).
  **Check it again when Next.js is upgraded:** a page left alone for longer than five minutes must
  answer `x-nextjs-cache: REVALIDATED`, not `STALE`.
- **What renders per request** (home page, header categories, the category list of catalog pages
  since #553, popular searches, sitemap) uses
  `getKeptApiClient()`: answers kept in this process for five minutes, then asked for again before
  they are shown. Visitors who arrive together share one request. *Amended by #579, 2026-12-26:* it
  no longer shares its answers with `getPublicApiClient()`. Both ask for the category list, and each
  product page made put its own answer in place of the kept one, which was then asked for again.
- **Catalog pages** ask the API for a category that is not in the kept list before they answer 404,
  so a new one works at once. A renamed or deleted one can take five minutes to change there.
  *Amended by #643, 2026-12-27:* at once, see below. *Added by #636:* a category's text and search fields are not kept at all: staff look
  at the page right after they save, and the answer is a cheap one.
- **When the API is down pages are still served.** Each client remembers the last good answer of
  the 1,000 addresses it refreshed last (some megabytes) and uses it on no answer, a 5xx or a 429,
  never on a 404. An API that hangs counts as down after 5 seconds. The home page tries again after 30
  seconds; a product page remade from old answers stays for another five minutes. A product page
  first visited during the outage, or after a restart, still shows the error page.
- **The sitemap** (#432, Q13) leaves out what cannot be loaded and logs it: a page missing from it
  for a while is not removed from search results. When no product loads at all it fails, so that
  crawlers keep the sitemap they have. *Amended by #801, 2027-01-01:* the products' addresses come in
  one answer of their own (`/store/product-addresses`), so they load all or not at all; before, 20,000
  products took 200 requests and 11 seconds.
- **Cost:** as many API requests as before, one refresh per page and language in five minutes and
  only when someone comes. The difference is who waits: the first visitor after five minutes waits
  for the API (tens of milliseconds normally; when it hangs, up to 10 seconds on a product page,
  which asks twice in a row) instead of nobody.
- **Several storefront servers** need no coordination: each keeps to the five minutes on its own.
- **What can still be older:** the browser keeps the menu's categories and popular searches for five
  minutes more, and Next.js's router keeps pages it prefetched in an open tab. The cart and
  checkout read current prices.
- **Alternatives.** *The API tells the storefront when staff change a product* (approved on
  2026-12-24 as Q1 in #432, not built here): a change would show at once instead of within five
  minutes, but it needs an outbox event, a job, a secret and a shared cache once there are several
  servers, and it does not cover stock that customers buy. It can be added on top. *Price and stock
  read live on the product page:* one API request per view, and none to show while the API is down.

### Staff's changes show at once (#643, 2026-12-27)

Five minutes was fine for customers but not for staff: they save, look at the shop, see the old
page in one language and the new one in the other, and save again.

- A saved product (with its variants, photos and stock) or category writes `catalog.changed` in the
  same transaction (ADR 0018). The worker's `catalog.refresh_shop` job sends the storefront
  `POST /api/refresh` with `STOREFRONT_REFRESH_SECRET` as a bearer token. In practice this takes a
  second or two.
- **Product pages** are found by tag. Every answer Next.js keeps has the tag `catalog`, and a
  product's own answer also `product:<slug>`. A changed product drops its page under all its
  addresses, former ones too. A changed category drops every page, as each one shows its category.
  `expire: 0` makes the next visitor wait for the new page instead of seeing the old one once more.
- **Answers kept in memory** (`getKeptApiClient()`, the proxy's known products) carry the number of
  changes at the time they were asked for; any change makes all of them out of date. The number is
  on `globalThis`, because Next.js loads a module separately for pages, route handlers and the
  proxy.
- **Stock** (second PR): placing, cancelling or expiring an order writes `stock.moved` with what
  could be ordered before and after. The catalog compares both with each variant's minimum and
  refreshes a product only when "in stock" turned: most orders change nothing customers see.
- **The five minutes stay** for everything else, and as the fallback: without the secret, or while
  the message cannot be delivered. The job stops trying after ten minutes, when the change shows
  anyway.
- **On AWS** (#665) Terraform makes the secret, and staging's load balancer, which is closed to
  strangers, lets the worker's address call this one path. With several copies of the storefront only
  one of them gets the message, the others follow within five minutes. Staging has one.
- **Not covered:** a changed product's card under "similar" on other products' pages (five
  minutes), and more than one storefront process: the message reaches one of them. Several would
  need a shared cache handler (Redis) or a message to each.
- *Alternatives:* the admin calling the storefront after a save, which loses the message when
  either is down and misses changes made any other way; no keeping at all, which makes every
  product view cost the API several requests.
