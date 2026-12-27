# 0047. Visits are counted with our own Umami, through the shop's server

- Status: Accepted
- Date: 2026-12-27

## Context

The shop wants to know how many people visit and at which step they leave before ordering (#676). Usual
tools set cookies, which needs a consent banner, and send visitors' data to another company. Our
addresses hold things nobody else should see: order IDs, sign-in and order tokens after `#`, searches.

## Decision

**Umami on the shop's own server, with its own database.** It sets no cookies and stores no IP address.
Off unless `ANALYTICS_URL` and `ANALYTICS_SITE_ID` are set.

**The browser tells the shop, and the shop tells Umami.** Umami's script is not loaded. A small component
sends the page's path to `POST /api/visits`; the storefront's server cleans it and passes it on. So the page
loads no third-party script, the Content-Security-Policy stays as it is, Umami need not be open to the
internet for counting, and one place decides what leaves the shop.

**Only known pages, without what is personal in them** (`apps/storefront/src/analytics/visit.ts`): every
order is `/orders`, the account is `/account`. Titles, searches and everything after `#` are never sent.
Of the page a visitor came from only the site is kept, and of the address's query only `utm_source`,
`utm_medium` and `utm_campaign`.

**Four steps:** product viewed, added to cart, checkout started, order placed. The cart and the
order are counted by the server once the API has confirmed them, not when a button is pressed. A repeated try of the same order counts once.

**Counting never disturbs the shop.** It runs after the answer is sent, waits three seconds at most, and is
dropped when 50 are already waiting. A failure is a warning in the log, at most once a minute.

## Consequences

- Numbers are estimates. People behind one address with the same browser count as one visitor, and the
  same person counts anew each month. Orders and money are counted by the shop's own reports.
- Country and city come from the IP address before it is forgotten, and are stored.
- The visitor's address is the last entry of `X-Forwarded-For`, right with one proxy in front of the
  storefront. With two, all visitors would look like one.
- `POST /api/visits` has no limit per visitor: somebody can make the numbers wrong, not the shop slow.
- Umami deletes nothing by itself. Keeping data for one year needs a job on the server (#676).
- One more program to run and update, with a sign-in of its own.

## Alternatives considered

- **Google Analytics:** the most reports, and needed to measure Google Ads, but cookies, a consent banner
  and visitors' data at Google. Can be added if the shop pays for such ads.
- **Plausible, Matomo:** Plausible also needs ClickHouse, a second kind of database. Matomo needs MySQL, and
  does far more than is asked for.
- **Umami's own script:** less code of ours, but it sends the whole address, title and query unless each
  page prevents it, and needs Umami open to every visitor.
- **Counting in our own database:** no other program, but the reports would be ours to build.
