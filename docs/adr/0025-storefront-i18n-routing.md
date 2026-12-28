# 0025. Storefront languages: next-intl, Ukrainian without a URL prefix

- Status: Accepted
- Date: 2026-12-18

## Context

The storefront serves Ukrainian, the default, and English (PROJECT_BRIEF §4). Catalog pages
must be indexable in both languages, and the brief plans static generation with revalidation
(ISR) for them, so a URL must show the same page to everyone who requests it. Most customers
read Ukrainian, and the shop's links (ads, social posts, Nova Poshta SMS) are shared without a
language choice. The admin is used only by staff, who work in Ukrainian.

Next.js 16 has no built-in i18n routing in the App Router. Its guide shows the pattern (a
`[locale]` root segment and a proxy that picks the locale) and lists libraries that implement
it. The product data already carries both languages (`localizedTextSchema` in
`@shop/contracts`); this decision covers the UI text and the URLs.

## Decision

- **next-intl** (4.17) for routing and messages in `apps/storefront`. Every page sits under
  `app/[locale]/`, whose layout is the root layout and sets `<html lang>`.
- **URLs:** `localePrefix: 'as-needed'`. Ukrainian has no prefix (`/catalog`), English is under
  `/en` (`/en/catalog`). `/uk/...` redirects to the unprefixed URL, so each page has exactly one
  URL per language. Responses carry `Link` headers with `hreflang` alternates.
- **The URL alone decides the language.** No redirect by `Accept-Language`
  (`localeDetection: false`) and no locale cookie (`localeCookie: false`): every URL shows the
  same page to every visitor, cache and crawler, and the shop sets no cookie before consent.
  Visitors switch with the language links in the header.
- **Routing in `src/proxy.ts`** (Next 16's name for middleware), on every path except Next's
  own files, files with an extension, and `/health/*`, which must answer without locale
  handling. Unknown paths render the localized `not-found` page through a `[...rest]` catch-all.
- **Messages** in `apps/storefront/messages/{uk,en}.json`. `uk.json` defines the keys: next-intl's
  `AppConfig` is typed from it, so an unknown key in `t(...)` and a key missing from `en.json`
  are type errors; a unit test catches keys that exist only in `en.json`. The locale list
  repeats `LOCALES` from `@shop/contracts`, checked equal by a test, because client components
  import the routing config and the contracts entry point would bring Zod into the browser.
- **Time zone** `Europe/Kyiv` for all formatting, whatever the server's own time zone.
- **The admin is Ukrainian only** and has no locale routing or next-intl. Its text lives in the
  components until staff need a second language.

## Consequences

- Ukrainian URLs are the short ones customers share, and English pages are separate, indexable
  URLs. Pages can be statically generated per locale (`generateStaticParams` in the layout).
- A visitor whose browser prefers English still lands on Ukrainian and has to click "English".
  We accept that for cacheable, predictable URLs; revisit if analytics show many English
  visitors leaving from Ukrainian pages.
- Every request to a page runs the proxy. It only rewrites or redirects, with no I/O.
- All links must use the `Link` from `src/i18n/navigation.ts` (or `getPathname`), not
  `next/link` with a hand-written path, or English visitors fall back to Ukrainian pages.
- The language links do not keep the query string yet; add it when a page with filters needs it.
- next-intl brings `@swc/core` and `@parcel/watcher` for its optional message extraction, which
  we do not use; their install scripts are denied in `pnpm-workspace.yaml`.

## Alternatives considered

- **A prefix for both languages (`/uk/...`, `/en/...`):** symmetrical and simpler to reason
  about, but every Ukrainian URL, the one almost everyone uses, gets longer, and `/` must
  redirect somewhere.
- **Language by domain (`shop.ua`, `en.shop.ua`):** a second domain and certificate to run
  for one language, and no clear gain for a single-country shop.
- **Language from `Accept-Language` or a cookie, same URL:** one URL would show different
  pages, which breaks caching, ISR and search indexing.
- **Next's own pattern without a library** (the dictionaries example in the Next guide): fewer
  dependencies, but we would write and maintain the proxy, locale-aware links, ICU message
  formatting (plurals matter in Ukrainian) and typed keys ourselves.
- **Other libraries** (next-i18next, lingui, paraglide): next-i18next targets the Pages Router;
  lingui and paraglide need a compile step for messages. next-intl is a widely used App Router
  option, supports server components, Next 16's `proxy.ts` and React 19, and the brief already
  chose it.

## Amendments

### Links from the API carry the language (2026-12-20, #310)

The API builds links to storefront pages: the bank's return URL and the order emails
(`/orders/{id}`), the email verification and password reset links (`/verify-email`,
`/reset-password`). They now use the same rule as the storefront: no prefix for
`DEFAULT_LOCALE` (`uk`, now exported by `@shop/contracts`), `/{locale}` for any other, through
one helper (`storefrontLink` in `apps/api/src/platform/`). The language is the order's for
order links and the user's for account links, the same one the email is written in. The
storefront's locale test checks its `defaultLocale` against `DEFAULT_LOCALE`, so the two cannot
drift. Links sent before this change have no prefix and open the Ukrainian page, as before.

### Language alternates in the pages, not in `Link` headers (2026-12-22, #338)

next-intl built its `Link` headers from the request's host, which a client chooses, and no page
had a canonical address. Every public page now has `<link rel="canonical">` and
`<link rel="alternate" hreflang>` (`uk`, `en`, and `x-default` pointing at `uk`) built from the
`STOREFRONT_URL` setting, and next-intl's `alternateLinks` is off, so the two can never disagree.
The sitemap lists both languages of each page with the same alternates.

### An administrator turns languages on and off (2026-12-28, #729)

Every language but Ukrainian can be turned off in the admin's settings (ADR 0048). What is stored is the
list of languages that are **off**, so one added to the code later is on by itself. While a language is
off, its pages lead to the same page in Ukrainian (307, not stored: it may come back), and it is missing
from the language links, the alternates and the sitemap. The API still takes and answers in every
language: old orders and accounts keep theirs, and so do their emails.

The proxy asks the API which languages are on, at most every five minutes, and at once after staff
changed something (#643). When the API cannot say, the last answer counts, or else all are on.

### Russian, and pages that are not translated (2026-12-28, #729)

Russian is under `/ru` by the same rules (ADR 0052). A product's or a category's page is named in the
sitemap and the alternates only in the languages it has a name in, and is `noindex` in the others.

### The admin is in Russian too (2026-12-28, #729)

The admin uses next-intl since #323 and is no longer in Ukrainian only: each staff member chooses
between Ukrainian and Russian. It still has no locale in its addresses (ADR 0054).
