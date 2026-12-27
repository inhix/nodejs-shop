# 0045. The shop's name, pictures and legal texts are supplied when it starts

- Status: Accepted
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
- The name and the home page's description are settings: `SHOP_NAME_UK`, `SHOP_NAME_EN`,
  `SHOP_DESCRIPTION_UK`, `SHOP_DESCRIPTION_EN`. Unset, the neutral texts stay. The Ukrainian name also
  stands in for a missing English one. A description falls back in its own language, so a search result
  never mixes two.
- The API and the worker read `SHOP_NAME_UK` for alerts to staff, for the staff's sign-in code app, and
  for the sender of emails unless `EMAIL_FROM_NAME` is set.
- During the build, asking for the name makes a page wait for a request, so no page is finished with the
  neutral name. The root layout asks for it, which covers every page. While the shop runs, this does
  not happen, so product pages keep their cache.
- The logo, the tab icon, the picture for shared links and the legal texts come from a folder on the
  server (the next steps of #666).

## Consequences

- A new name needs a restart, not a build. All of the shop's processes need the same one.
- Password reset and email confirmation are no longer finished during the build; they are made for each
  visit, like most pages.
- Sign-in codes set up before a change of name keep the old label in the app. They still work.

## Alternatives considered

- **Edited in the admin:** no server access needed, but the API would have to answer before any page
  can show its header, for something that changes once in years.
- **`NEXT_PUBLIC_*` variables or a build argument:** the name would be inside the images.
- **Marking each page as rendered per request:** easy to forget on the next page.
