# 0045. The shop's name, pictures and legal texts are supplied when it starts

- Status: Accepted; the legal texts, the home page's description and the shop's phone, email and hours
  can also be edited in the admin, which then counts ([ADR 0053](0053-page-texts-in-the-admin.md))
- Date: 2026-12-27

## Context

The real shop runs from a private copy that only adds files (ADR 0043), and nothing that identifies it
may be in this repository or in its images. The name was written into the message files, there was no
logo, and the legal pages always showed the general texts from here.

Next.js finishes some pages during the build, where no settings exist. A name put into such a page
would stay wrong until the next build.

## Decision

- What the shop is called and looks like is set on the server, not in the admin: it rarely changes, and
  a mistake would show on every page. What staff change often (links, products, texts) is in the admin.
- The name and the home page's description are settings: `SHOP_NAME_*` and
  `SHOP_DESCRIPTION_*`, one per language. Unset, the neutral texts stay. The Ukrainian name also
  stands in for a missing one. A description falls back in its own language, so a search result
  never mixes two.
- The API and the worker read `SHOP_NAME_UK` for alerts to staff, for the staff's sign-in code app, and
  for the sender of emails unless `EMAIL_FROM_NAME` is set.
- During the build, asking for the name makes a page wait for a request, so no page is finished with the
  neutral name. The root layout asks for it, which covers every page. While the shop runs, this does
  not happen, so product pages keep their cache.
- The logo, the tab icon and the picture for shared links come from one folder on the server,
  `SHOP_FILES_DIR`, each optional: `logo` (SVG or PNG), `icon` (PNG or SVG, square) and `share` (JPG or
  PNG). The storefront reads them into memory when it starts. A wrong, too large or unknown file stops
  the start and is named, so a mistyped file name is found by whoever installs the shop.
- *Added by #821, 2027-01-02:* `email-logo` (PNG), the logo in emails to customers
  ([ADR 0062](0062-design-of-customer-emails.md)).
- The logo replaces the name in the header; its text for screen readers is the name. The footer keeps
  the name as text.
- A shared link shows the product's or category's photo, else the shop's picture. A category without a
  photo of its own shows its newest product's, as on the home page.
- The storefront serves the pictures itself, at `/shop-files/...`, with a version in the address: they
  belong to the installation, not to what staff upload. An SVG may contain scripts, so these answers
  have a policy that lets nothing run.
- The legal texts come from the same folder, `legal/{uk,en}/{page}.md`: all pages in every language, or
  none. Beside the lawyer's contract, a general text from this repository could contradict it. A
  missing page, a mistyped name or placeholder, HTML and a file that is not UTF-8 stop the start.

## Consequences

- A new name needs a restart, not a build. All of the shop's processes need the same one.
- Password reset and email confirmation are no longer finished during the build; they are made for each
  visit, like most pages.
- A new picture or legal text needs a restart too, and a mistake in it keeps the storefront from
  starting: a change is tried in a second container first (`docs/runbooks/shop-files.md`).
- A new language or legal page needs its files in the folder before that release can start.
- Browsers and messengers that kept an old picture see a new address.
- Sign-in codes set up before a change of name keep the old label in the app. They still work.

## Alternatives considered

- **Edited in the admin:** no server access needed, but the API would have to answer before any page
  can show its header, for something that changes once in years.
- **A missing legal page falls back to the general one:** the start never fails, but the shop could
  publish terms nobody agreed to.
- **Pictures in the object storage, beside the products':** they would need an upload step on a new
  server before the shop looks right, and a broken file would show only to customers.
- **`NEXT_PUBLIC_*` variables or a build argument:** the name would be inside the images.
- **Marking each page as rendered per request:** easy to forget on the next page.
