# 0033. Typed product details and variant colours

- Status: Accepted
- Date: 2026-12-23

## Context

The shop sells fabric (#344). Customers choose fabric by what it is made of, how wide and how
heavy it is, its pattern and its colour, and the E1 design (#346) filters the catalog by exactly
these, each option with a count: Склад (Бавовна, Льон, Віскоза, Поліестер, Змішані), Колір (12
families shown as circles), Ширина and Щільність in fixed ranges, plus price and stock. Cards show
"100% бавовна · 220 см" and colour squares. Until now these facts lived only in the free-text
description, and a variant's colour only as a free attribute value ("синій").

The shop also sells pieces (clothes), whose composition, pattern and colour matter too, but
which have no width or density per square metre. Nothing that works today should change
(the owner, #365: extend, don't rewrite).

## Decision

We store a product's details as typed fields and a variant's colour as typed columns:

- **`product_details`**, one row per product while it has any, keyed by the product. Edited
  through the product, under its version, and recorded in its audit entries:
  - `composition`: fibres from a fixed list (cotton, linen, viscose, polyester, wool, silk,
    elastane, polyamide, acrylic) with whole percentages that add up to 100, each fibre once,
    stored largest share first, as EU textile labels list them (Regulation (EU) 1007/2011);
  - `fibre_group`: what the Склад filter groups by, derived from the composition by the catalog
    service: the main fibre when it makes up at least 80%, otherwise `mixed`
    ("95% бавовна, 5% еластан" is cotton, "55% льон, 45% бавовна" is mixed). Stored so the filter
    and its counts read a column, not JSON; a check keeps it present exactly when a composition is;
  - `width_cm` (30–400) and `density_gsm` (20–1000), **for fabric sold by length only**: the API
    refuses them for pieces (`not_sold_by_length`, as for a price per metre in ADR 0032);
  - `pattern`: plain, stripes, check, dots, floral or print;
  - `care`: a short line in Ukrainian and optionally English. Care symbols (ISO 3758) can follow.
- **Variant colour**: `color_families`, one or two of the 12 E1 families (two for a print: its
  ground and its pattern), and `swatch_hex`, the shade of its square (`#rrggbb`, lower case). The
  colour's name stays in `attributes` ("синій"), where customers already see it.
- Staff send the details whole on create or edit (`details`, or `null` to remove them); every
  field may be empty. The lists are the contracts' (`FIBRES`, `PATTERNS`, `COLOR_FAMILIES`); the
  database checks use the same lists. Labels live in the apps' messages.
- The storefront reads them on the product (`details`, care in the request's language) and on
  each variant. Filters, their counts and totals use them in the next step (#376 F2).

## Consequences

- Filtering and counting are plain column comparisons, which index well; no JSON paths in the
  catalog queries.
- New kinds of fact need a migration and a contract change. That is acceptable for a shop with
  one main kind of goods; a general attribute system can come if the catalog broadens.
- The 80% rule is a single constant (`MAIN_FIBRE_MIN_PERCENT`); changing it means rewriting
  `fibre_group` for existing rows, a one-statement migration.
- Two colour families per variant keep prints findable by either colour; a third would need a
  check and contract change.

## Alternatives considered

- **A general attribute system** (Magento's EAV attributes, Shopify's metafields with filter
  definitions): staff define attributes and which become filters. More flexible, but much more to
  build (definitions, value types, admin screens, generic facet queries), for facts we already
  know.
- **JSON on the product** (one `details` document): simpler to add, but every filter and count
  would read JSON paths, and the database could not check ranges and lists as plainly.
- **Listing a blend under every fibre it contains** instead of a main fibre and `mixed`: no
  "Змішані" option, and a 95/5 cotton with elastane would also appear under elastane, which
  customers do not look for.
- **Colour as one family per variant**: simpler, but a white fabric with blue dots could be found
  only as white or only as blue.

## Amendments

### 2026-12-23: extra spec rows (#385)

Some products need facts the typed fields don't cover (weave, shrinkage, transparency). A product's
details also hold `extra`: up to 20 rows of a label and a value, each in Ukrainian and optionally
English, kept in staff's order and shown on the product page after the typed rows. They are not
filtered by: a fact that becomes a filter still gets a typed field, as above. Stored as a JSON
array on `product_details` (`product_details_extra_array` checks its type); the contracts check
each row. This is the "additional information" table most shops have (Shopify metafields shown
on the product page, WooCommerce product attributes), next to typed fields rather than instead
of them.

### 2026-12-25: colour together with "in stock" (#425 N14)

A product matched "blue" and "in stock" when it had a blue variant and any variant in stock, so a
fabric whose blue was sold out was found for "blue, in stock". With `inStock`, a product's colours
are now only those of its variants in stock, for the filter and for the numbers beside the colours.
The other filters are about the product, not a variant, so nothing changes for them.

### 2026-12-28: templates for details (#719)

Staff typed the names of the extra rows anew for every product. A template (`details_templates`) keeps them
under a name, **without values**: only the names are the same from product to product, and a value that came
along unnoticed would be a wrong fact in the shop. Shopify's way is to duplicate a product with everything it
has, and merchants there ask how to leave some of it out. Staff can still copy another product's details with
the values when they mean to.

A template only starts a form. No product refers to it, so changing or deleting one changes nothing in the shop.
