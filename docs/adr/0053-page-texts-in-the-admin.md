# 0053. The front page and the footer's pages are edited in the admin, in versions

- Status: Accepted
- Date: 2026-12-28

## Context

The front page's texts are in the storefront's code. The offer, the privacy policy and the other pages
of the footer are files in this repository or on the shop's server (ADR 0045), and a change needs a
restart. The owner wants to edit all of them in the admin, in every language (#734). The offer is a
contract: it must stay known which text applied when somebody ordered.

## Decision

**A table of versions, `page_versions`, in the settings module.** Each save adds a row with the whole
page in every language. Customers see the latest one. Rows are never changed or removed, and an earlier
version comes back as a new one.

**Until the first save the storefront's own texts count.** It has them, partly in the shop's files, and
gives them to the API at `/api/start-texts`; they are public already. The first save keeps them as
version 1, so the original can be brought back.

**A page saved in the admin counts instead of the server's file**, page by page. The seller's legal name,
tax number and address stay settings of the server, because they must match the registration. The shop's
phone, email and opening hours move to the admin, as one setting (ADR 0048).

**Formatted texts as Markdown (ADR 0044), without images.** The seller's details are written as
`{{sellerName}}`; a text with an unknown one is refused.

**A translation is there as a whole or not at all.** Without one, customers see the Ukrainian text. When
the Ukrainian text changes and a translation does not, customers keep seeing the translation and the
admin marks it as outdated, until somebody changes it or confirms that it still fits.

**Only administrators,** with `settings:write`, as for the other settings.

## Consequences

- An unedited page can be opened in the admin only while the storefront runs; otherwise it answers 503
  `start_texts_unavailable`. Pages already edited do not depend on it.
- The part of the privacy policy about counting visits is left out of the start text while nothing is
  counted. In an edited policy it is ordinary text: whoever turns the counting on has to add it.
- A new text in the design of the front page needs a default for the versions stored before it.
- The audit log names the page and the version; the texts are in the version.

## Alternatives considered

- **One row per page in `shop_settings`:** no new table, but earlier texts would only be in the audit log,
  in pieces.
- **The start texts copied into the database by a migration:** no request to the storefront, but the
  shop's own files are not in this repository.
- **A content management system:** drafts and previews come with it, but it is one more service to run
  for six pages.
- **Hiding an outdated translation:** customers would never read old terms, but a corrected comma would
  switch a page to Ukrainian.

## Amendments

- 2026-12-29 (#765): the storefront shows its start texts the way it shows a saved page (`RichText`), so
  the first save changes nothing that customers see. The shop's own files may only have what that shows:
  a table, a quote or an image stops the start, as HTML does. A page without a translation is marked as
  Ukrainian and search engines are not offered it, whether it was saved or comes from a file. The seller's
  details are filled in in a page's title too; the front page takes none.
