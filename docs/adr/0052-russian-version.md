# 0052. The shop in Russian, next to Ukrainian and English

- Status: Accepted
- Date: 2026-12-28

## Context

Some customers read Russian more easily than Ukrainian, and the owner wants the shop in Russian too (#729).
Until now the code had two languages and in places read them as "English, or else Ukrainian". Ukrainian law
wants the shop to open in Ukrainian and to have no less content in it.

## Decision

**Russian is a third optional language** in the same lists and fields as English: `/ru/…`, `ru` in every
translated text, in orders, accounts and emails. Ukrainian stays required, the default, and always on. An
administrator can turn any other language off (ADR 0025, Amendments).

**A missing translation shows the Ukrainian text,** as in English today, never the English one.

**Search looks in every language at once,** whatever language the page is in.

**What stays Ukrainian:** Nova Poshta's cities and branches, the names on fiscal receipts, and LiqPay's
payment page, which has no Russian.

**Search engines are offered a page only in the languages its name is translated into.** Otherwise the
Russian address would be the Ukrainian text once more. The store API lists those languages in `languages`
for a product and a category; the storefront leaves the others out of the sitemap and of `hreflang`, and
marks them `noindex`. This holds for English too. Customers can open such a page and order from it.

**The legal pages are translated too,** and say that the Ukrainian text is the binding one. A shop with legal
texts of its own (ADR 0045) and none in Russian shows its Ukrainian ones there.

## Consequences

- A text in code now needs three versions; a missing one is a type error.
- `products.search_vector` and `search_name` are changed in place (`SET EXPRESSION`). What Drizzle generates
  for a changed generated column drops it, and its indexes with it, without making them again.
- Postgres rewrites the products table for that: seconds for a few thousand products, in which it is locked.

## Alternatives considered

- **Machine translation on the page:** no work for staff, but mistakes about sizes, care and payment, and
  nothing search engines should index.
- **A separate Russian site:** a second catalog, stock and orders to keep in step.
