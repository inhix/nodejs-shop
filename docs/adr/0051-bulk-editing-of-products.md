# 0051. Bulk editing of products: a preview, then exactly its values

- Status: Accepted
- Date: 2026-12-28

## Context

Staff want to change the status, category, price or sample price of many products at once (#725),
and to see the result before it is saved. Between looking and saving, a colleague may change one of
the products. A wrong percent on 200 products is an expensive mistake, so it must be easy to undo.

## Decision

- **Two calls.** `POST /admin/products/bulk/preview` takes the products (IDs, or the list's filter)
  and one change, and answers old and new values. It saves nothing. `POST /admin/products/bulk`
  takes the new values themselves, not the change, with the versions the preview read.
- **The API works prices out.** The admin only sends back what the preview answered. Percent and
  amount are integer arithmetic, rounded to a whole hryvnia, half up; a fixed price stays as typed.
- **One transaction per product**, by the code of a single edit (`updateIn`, `updateVariantIn`), so
  versions, locks and the audit log are the same. A product's variants are saved together or not at
  all. A refused product has its own `outcome` and does not stop the others.
- **Undo is the same call** with the old values and the versions the save answered. A product
  changed again since then is refused as stale and keeps the newer change.
- **At most 200 products** in one edit, saved one after another while staff wait. With many variants the
  admin sends them in several requests, because one may have 1 MB (#769).

## Consequences

- What staff confirmed is what is saved, also when a price changed in between: then it is refused.
- Sending a save twice changes nothing the second time: the versions no longer match.
- The undo lives in the admin's page. Once it is left, the old values are only in the audit log.
- A bulk edit is not atomic. Staff see which products were left out, and why.
- More than 200 products need several edits. If that becomes usual, this moves to a queued job.

## Alternatives considered

- **Sending the change again when saving** ("+10%"): shorter, but it could save other values than
  those shown, and a repeated request would raise prices twice.
- **All or nothing:** one colleague's edit would refuse 199 good changes.
- **A queued job:** staff are waiting for the answer, and 200 small transactions take seconds.
- **A table of bulk edits with undo at any time:** more to store and explain. The planned catalog
  backups (#184) cover older mistakes.
