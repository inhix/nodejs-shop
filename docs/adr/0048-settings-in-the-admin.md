# 0048. What an administrator sets for the whole shop is in one table

- Status: Accepted
- Date: 2026-12-27

## Context

An administrator should change the shop's social media and messenger links without a developer (#685).
Until now everything about the whole shop came from environment variables or files (ADR 0045), which need
access to the server and a restart. More such settings will follow, e.g. opening hours (#620).

## Decision

**A `settings` module with one table, `shop_settings`:** one row per setting, with its `key`, a JSON `value`
and a `version`. Each setting has its own schema in `packages/contracts`, checked when it is written and
again when it is read, and its own routes. There is no route for "any setting".

**A setting is saved as a whole,** with the version it was read with, like products. So adding, changing,
ordering and removing links is one action and one entry in the audit log, and two people cannot overwrite
each other.

**Only administrators,** with a permission of its own, `settings:write`.

**What belongs to the installation stays outside:** name, domain, seller details and secrets are read at
start (ADR 0045). A secret never goes into this table.

**Links are built by us from what was typed.** Social media: an `https` address on the network's own site,
without what follows `?`. Telegram: a username. Viber: a phone number. So no link can lead elsewhere.

**A change shows at once** through the `settings.changed` event, which makes the storefront forget what it
keeps (#643).

**The line above the header links to the shop's own pages only** (#735): the address is checked against
the shop's and kept as a path without its language, so visitors stay in theirs.

## Consequences

- A new setting needs a schema, routes and a migration for its key, but no new table.
- Postgres does not check what is inside `value`; only the module writes it.
- A new network means a change in the code: its site, its icon and its name.

## Alternatives considered

- **A table of links, a row each:** more checks by the database, but order and "the whole list changed"
  become several writes, and every later setting needs a table of its own.
- **Environment variables, like the seller's details:** no page to build, but every change needs a
  developer and a restart.
- **Free addresses for any site:** no change for a new network, but a mistyped or harmful link would reach
  every page.
