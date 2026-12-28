# 0054. The admin in Ukrainian and Russian, each staff member's own choice

- Status: Accepted
- Date: 2026-12-28

## Context

The admin was in Ukrainian only (ADR 0025). Some staff read Russian more easily, and the shop itself is in
Russian since ADR 0052 (#729). Unlike the shop's pages, the admin's are private: nothing indexes or caches
them, and one person always sees them in one language.

## Decision

- **Two languages, Ukrainian and Russian.** Ukrainian is the default. English is not offered: nobody asked
  for it, and it would be 1,650 more texts to keep in step.
- **The choice is on the account,** in the `locale` it already had for the emails about it, changed through
  `PATCH /me`. So it follows the person to another device, and those emails are in the same language.
  An account in English sees the admin in Ukrainian.
- **A cookie on the device has a copy,** `__Host-language`, written on sign-in and on a change. Pages read
  only the cookie, so no page waits for the API to know its language, and the sign-in page has it too. It
  holds a language's code, nothing about the person, and stays after signing out.
- **No language in the addresses.** A link one staff member sends another opens in the reader's language.
- **One button in the header changes to the other language,** named in that language.
- **`messages/uk.json` defines the texts,** as in the storefront. A text missing in Russian is a type error; a test
  finds one left in Ukrainian, and a sentence naming a button differently from the button itself.
- **The staff guide is in both languages too,** in `packages/staff-guide` (`articles/` and `articles/ru/`). The topics
  and questions have the same addresses, so a link to an answer opens in the reader's language. Tests find an answer
  with fewer steps in one language, and a button named differently from the admin's.
- **The helper answers in the account's language,** from the guide in that language and with its names for buttons
  and statuses. What it looks up keeps its Ukrainian labels, and Claude is told to say the rest in Russian. Product
  texts it writes stay as they were: the language there is the product's, not the reader's.

## Consequences

- Every new text of the admin needs both languages, and so does every new question of the guide.
- Changing the language on one device changes another only at its next sign-in.
- When the API cannot be reached, the language changes on this device only, and nobody is told. The helper
  then still answers in the old one.
- What the shop stores stays as it is: products, notes and reasons appear as they were written, and Nova
  Poshta's answers in Ukrainian. Fields for Ukrainian texts are marked `lang="uk"`, so a Russian page does not
  check their spelling as Russian.
- A payment's purpose for the bank stays Ukrainian in the Russian admin, as it is copied into a document.
- `global-error.tsx`, shown when even the layout fails, is in Ukrainian for everyone.

## Alternatives considered

- **Only a cookie:** no change in the API, but every new device starts in Ukrainian, and emails to a member of staff
  would be in another language than their work.
- **Reading the account on every page:** always current, but the language would wait for `GET /me`, and the
  sign-in pages would still need a cookie.
- **The browser's language:** computers in Ukraine are often set to a language their user did not choose.
- **`/ru` in the addresses, as in the shop:** links between staff would carry the sender's language.
