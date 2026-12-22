# 0030. Visual design E1: colours, fonts and square corners

- Status: Accepted
- Date: 2026-12-22

## Context

The storefront and the admin used shadcn/ui's neutral theme as generated: grey on white, rounded
corners, the system font. It works, but it looks like every other new shop, and reviewers of the
design pass (#346) asked for a look of its own that is still simple.

The shop sells fabric, mostly budget-friendly with some mid-range. Customers judge colour and
texture from photos, so the page around the photos must not tint them. The site is Ukrainian
first: every font must cover Cyrillic well. Pages are checked with axe (WCAG 2.1 AA) in the e2e
tests (#343).

The owner compared four directions on a design canvas and approved **E1** on 2026-12-22, with
mockups of the home page, the catalog and the search dropdown at 1440, 1024, 768 and 390 px.

## Decision

Both apps use E1 through the shared theme in `packages/ui/src/styles.css`, keeping shadcn's token
names so the components work unchanged:

- **Colours:** white background `#FFFFFF` (fabric colours are judged against it), warm ink
  `#1F1B16` for text, brick red `#A8352A` for actions and focus, soft pink `#F3E1DD` for chips and
  selected items, cream `#F7F3EC` for the few panels (facts strip, footer) with secondary text
  `#5E564C`, olive `#4F5E30` for small labels (a new `label` token), neutral lines `#E4E2DE`, ink
  borders on form fields. Errors use their own darker red `#B42318`, so an error never reads as an
  action, and always come with text.
- **Fonts:** Onest for text, Literata for h1 and h2, JetBrains Mono for small labels and specs.
  Each app loads them with `next/font/google` as variable fonts (Cyrillic and Latin), so they
  are downloaded at build time and served from the app's own domain: no request to Google from
  the browser, and `font-src 'self'` stays. JetBrains Mono is not preloaded.
- **Shape:** square corners (`--radius: 0`), outline buttons with a 1.5 px ink border, semibold
  button labels. Component sizes stay as they are; the large buttons and fields of the E1 pages
  are set per page.
- **No dark mode:** E1 has none, so the unused dark palette and `dark:` classes are removed.
- **Contrast is tested:** `packages/ui/src/colour-contrast.spec.ts` checks every text/background
  token pair for 4.5:1 and the field border and focus ring for 3:1.

The layouts of each page (header, home, catalog and the rest) follow the mockups and are built
in the design pass PRs listed in #346.

## Consequences

- Every page changes look at once, the admin included, with no change to markup or behaviour,
  so the e2e tests (roles and text) keep passing.
- Builds download the fonts from Google Fonts; a build without network access fails. CI and the
  Docker builds have network. Pinned font files in the repository (`next/font/local`) would
  remove that dependency if it ever becomes a problem.
- Three font families cost some page weight: two preloaded variable fonts, two subsets each.
- shadcn components added later need their `dark:` classes removed and their colours checked
  against these tokens.
- Revisit when the shop gets its name and logo: the palette may need to follow the brand.

## Alternatives considered

- **Keep shadcn's neutral theme:** the generic look the design pass is meant to replace.
- **A cream page background (direction A on its own):** warmer, but it tints the fabric photos;
  the owner chose white for colour accuracy and kept cream for small panels only.
- **One font for everything (direction E2, Onest only):** simpler and lighter, but the owner
  preferred E1's serif headings.
- **Fonts from Google's CDN or `@fontsource` packages:** the CDN means third-party requests and a
  CSP change; `@fontsource` adds a dependency for what `next/font` already does.
- **Brand red for errors too:** fewer colours, but errors would look like buttons.
