# 0062. Emails to customers have the shop's design, from our own templates

- Status: Accepted
- Date: 2027-01-02

## Context

Emails were plain text with a small table and a link (ADR 0023). Customers should recognise the shop in them
(#821): its logo, colours and contacts, and one clear button. Mail programs are far behind browsers: Outlook
on Windows lays emails out like Word, Gmail drops most of a style sheet and shows no SVG, and each makes its
own dark mode.

## Decision

**Our own templates, no library.** `templates/layout.ts` has the few parts an email needs (paragraph, button,
rows of a table, header, footer) as functions that take plain text and escape it. Tables and inline styles
carry the design. The style sheet holds only what may be missing: narrower margins on phones and the
dark colours. Every email keeps a complete plain-text part, now with the contacts too.

**Staff alerts stay plain,** and so does a customer's message to the support address.

**The logo is `email-logo.png` in the shop's folder** (ADR 0045), served by the storefront, which checks it when
it starts. It is a file of its own, because the shop's logo may be an SVG. Without it, the name is shown as
text. It keeps a white ground in dark mode: dark letters on a dark ground would be gone.

**The worker asks the storefront** for the logo's address, the shop's name in each language and the contacts from its
settings (`GET /api/email-frame`), and keeps the answer for five minutes. The phone, email and opening hours an
administrator saved count first (ADR 0053).

**Nothing of this can stop an email.** When the storefront does not answer within 3 seconds, the last answer is
used, else `SHOP_NAME_UK` and `SUPPORT_EMAIL`; it is asked again after a minute. The same goes for the
saved contacts: when the worker has never read them, only `SUPPORT_EMAIL` is shown, because the storefront's may be out of date.

## Consequences

- A new logo or phone number shows in emails sent from then on. An email already sent loads the logo from the
  shop, so it shows the new one too, or only the name when the file is gone.
- The address of the logo is the shop's own, without anything about the recipient, so the shop does not learn
  who opened an email.
- An emailed page cannot be tested like a web page: a change of the design has to be looked at in real mail
  programs.
- The colours are written in two places, here and in `packages/ui/src/styles.css`.

## Alternatives considered

- **MJML or React Email:** less table code to write, but a large dependency for about ten short emails that share one
  layout.
- **The logo inside each email (`cid:` or `data:`):** shows without loading images, but Gmail drops `data:` images, and an
  attachment makes each email bigger and shows a paper clip in some programs.
- **Settings of their own for the worker:** no request to the storefront, but the same names, contacts and logo would have
  to be set twice and kept equal.
- **The shop's logo drawn as a PNG by the worker:** no second file, but fonts in an SVG would be missing on the server.
