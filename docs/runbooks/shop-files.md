# The shop's own pictures and legal texts

The real shop's logo and contracts are not in this repository (ADR 0045). They are files in one folder
on its server, which the storefront reads when it starts. The name, the description and the seller's
details are settings: `SHOP_NAME_*`, `SHOP_DESCRIPTION_*` and `SELLER_*` in `.env.example`.

```
shop-files/
  logo.svg          or logo.png: in the header, up to 200 KB
  icon.png          or icon.svg: in the browser tab, square, a PNG at least 180 x 180 px, up to 200 KB
  share.jpg         or share.png: for shared links, best 1200 x 630 px, up to 600 KB
  email-logo.png    the logo in emails to customers, best 480 px wide, up to 200 KB
  legal/
    uk/             offer.md, privacy.md, delivery-payment.md, returns.md, contacts.md
    en/, ru/        the same five
```

An administrator can also edit the legal texts, and the shop's phone, email and opening hours, in the admin
(ADR 0053). A page saved there counts instead of its file, so a file changed later does not show. The name,
tax number and address in `SELLER_*` always count. A language without a page is marked as Ukrainian, and
search engines are not offered it.

Each picture is optional. Without `legal/` the general texts of this repository are
shown. With it, all five files are needed in `uk/` and in every other folder that is there; a language
without a folder shows your Ukrainian texts. A `README.md` for your own notes may stand anywhere.

## The logo in emails

Gmail and Outlook show no SVG, so emails have a logo of their own, `email-logo.png`. Without it they show the
shop's name as text. It is shown at most 240 x 48 px, so save it twice as large (480 x 96 px) to be sharp on phones.
Choose a white background, not a transparent one: in dark mode some mail programs put a dark ground behind it.
The emails load it from the shop's address, so from a shop on your own computer it shows only there.

After a change, send yourself an email, for example by asking for a new password, and look at it on a phone
and in Outlook.

## Writing the legal texts

1. Copy `apps/storefront/content/legal/` as a start, and replace the text with the lawyer's.
2. Save each file as UTF-8 text with the ending `.md`, not as a Word document.
3. The first line is the page's title: `# Публічна оферта`. Sections start with `## `, list items with
   `- ` or `1. `, and `**two stars**` make text bold. A line break in
   the file is one on the page, so do not wrap lines. HTML, tables, quotes and images are refused: the shop
   would show the signs they are written with.
4. Write the seller's details as placeholders, so a new phone number is changed in one place:
   `{{sellerName}}`, `{{sellerTaxId}}`, `{{sellerAddress}}`, `{{sellerPhone}}`, `{{sellerEmail}}`,
   `{{sellerHours}}` and `{{shopUrl}}`. No spaces inside the brackets.
5. Leave `{{#analytics}}` and `{{/analytics}}` in the privacy policy, each on a line of its own: what is
   between them is shown only while visits are counted ([`analytics.md`](analytics.md)).
6. The privacy policy must name everybody who receives customers' data
   (`docs/security-data-and-keys.md`).

The page's name in the footer and in the browser tab does not change with the file's title. A page saved in
the admin gives the browser tab its own title.

## Giving the folder to the storefront

Mount it read-only and name it in `SHOP_FILES_DIR`, as an absolute path inside the container:

```bash
docker run ... -v /srv/shop-files:/shop-files:ro -e SHOP_FILES_DIR=/shop-files shop-storefront
```

A change shows after the storefront is started again. If something is wrong, it does not start, and its
log lists every problem:

```
Invalid configuration:
  - SHOP_FILES_DIR: Logo.svg: expected logo.svg, logo.png, icon.png, icon.svg, share.jpg, share.png, email-logo.png
  - SHOP_FILES_DIR: legal/en/returns.md: is missing, a language needs all its pages
```

So try a change before the real shop is restarted with it: start a second container with the new folder,
and read its log.
