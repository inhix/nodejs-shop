# @shop/staff-guide

The written guide to the admin, for people who run the shop (#550), in Ukrainian. The admin shows it at
`/help`, and the helper answers from it.

- One file per topic in `src/articles/`. Write a question as staff would ask it, then short steps.
- Write it in Ukrainian from the start, the way a colleague would explain it, never as a translation from
  English.
- Plain text only. A name in «…» must be the exact text of a button, field, status or page. The admin's
  `src/help/guide.spec.ts` checks each one, so renaming a button fails that test until the guide follows.
- When a page starts working differently, change its topic in the same PR.
