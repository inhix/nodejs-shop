# 0027. Product images on the storefront: originals now, resizing later

- Status: Accepted
- Date: 2026-12-20

## Context

Staff upload product photos to object storage (ADR 0015). Each image's URL is
`ASSETS_BASE_URL` + key: SeaweedFS (`http://127.0.0.1:8333/shop-media`) locally, CloudFront in
AWS. The storefront showed a placeholder instead (#305), for two reasons:

- **The CSP allowed images from the storefront's own origin only** (`img-src 'self'`). The
  media origin is another origin, and it differs per environment. The CSP was set in
  `next.config.ts`, which Next.js evaluates at build time, while one Docker image runs in every
  environment (ADR 0008).
- **Nothing resizes images yet** (ADR 0015). An original may be up to 10 MiB; a catalog card
  needs a few hundred pixels.

How others serve product photos:

- Shopify serves them from its own CDN and resizes on request through the URL (a width
  parameter).
- Next.js on Vercel uses the built-in optimizer at `/_next/image`, on the site's own origin.
- On AWS the usual setup is CloudFront with AWS's Dynamic Image Transformation for Amazon
  CloudFront solution (formerly Serverless Image Handler): resizing through URL parameters,
  with a custom `next/image` loader on the site's side.

## Decision

Show the originals now, and keep resizing a one-place change for later.

- **The CSP for pages is set at run time.** The proxy (`src/proxy.ts`) sends the
  Content-Security-Policy on every page, built by `contentSecurityPolicy()`
  (`src/security/content-security-policy.ts`). It is the baseline policy plus the media origin
  in `img-src`. The origin comes from the storefront's own `ASSETS_BASE_URL` (the same value as
  the API's), validated at startup; only its origin is used, never a path or wildcard.
- **`next.config.ts` keeps the strict baseline** (`img-src 'self' blob: data:`) on every path,
  built by the same function, so the two cannot drift apart. Paths the proxy does not run on
  (Next's own files, health checks, files with an extension) keep it. A header the proxy sets
  replaces the `next.config.ts` one rather than adding a second policy; this was checked
  against a production build (`next start`), and the proxy tests pin the header.
- **Every product photo goes through `ProductImage`** (`src/images/product-image.tsx`): a
  `next/image` that fills a frame set by its parent and crops to it (`object-cover`), with
  `sizes` per use. Until the media origin can resize, it is `unoptimized`, so the original is
  shown as stored.
- **Catalog cards** show the product's first image in a 4:5 portrait frame (common for
  clothing), lazily loaded, with empty alt text: the card's link already reads the product's
  name. A product without images keeps the placeholder.
- **The product page** shows a gallery: one image in a 4:5 frame, loaded eagerly with high
  fetch priority (the page's largest element), and thumbnails to switch it. The selected
  variant's own images (`variantId`) come first. The variant is read from `?variant=` in the
  browser, as the purchase panel does, so the page stays one cached render (ADR 0008,
  Amendments).

## Consequences

- One image serves every environment; the media origin is configuration, like `API_URL`.
- **Until resizing exists, cards load originals.** Acceptable for development and the demo
  catalog (100–550 KB at 1200 px), not for launch: resizing must land with the AWS
  infrastructure (Phase 8). Then `ProductImage` drops `unoptimized` and gets a loader that
  asks the media origin for a width; nothing else changes, because every image already passes
  `sizes`.
- The proxy now runs `getConfig()` on every page. Config is validated at startup
  (`src/instrumentation.ts`), so a missing or invalid `ASSETS_BASE_URL` stops the server
  before it serves anything; CI's image smoke test passes one.
- Images from any other origin stay blocked on pages, as before.

## Alternatives considered

- **Next.js's built-in optimizer (`/_next/image`).** Keeps `img-src 'self'` and resizes
  today. But `images.remotePatterns` is read at build time, so the media host would have to be
  baked into the build (one image per environment) or allowed by a wildcard broad enough to
  turn the storefront into an image proxy for other hosts. Locally it also needs
  `dangerouslyAllowLocalIP`, because SeaweedFS runs on 127.0.0.1. And it puts resizing work on
  the storefront's containers.
- **Resizing at upload in the API.** A queued job makes fixed widths (for example 400, 800
  and 1600 px WebP) with `sharp`. Works without new AWS services, but needs a schema change
  for the renditions, a new dependency, and a backfill of existing images. Can still be chosen
  over the CloudFront solution when resizing is decided; the storefront side is the same loader
  either way.
- **`img-src https:` (any https origin).** No configuration, but allows images from anywhere,
  which a specific origin does not need.

## Amendments

### 2026-12-23: category images (#392)

Category lists show an image beside the name. A category has at most one of its own
(`categories.image_key`), uploaded by staff as in ADR 0015, under `categories/{categoryId}/`:
`POST /admin/categories/{id}/image/uploads`, then `PUT /admin/categories/{id}/image`; `DELETE`
removes it. The nightly sweep covers that folder too.

Without its own image, a category shows the first image of its newest visible product, its
subcategories' products included, as Shopify's collections fall back to a product's image. So the
lists have images before staff upload any. The image is decorative beside the category's name and
has no alt text.

`GET /store/categories` returns it with the category's product count and lowest price, computed
on request. The storefront caches the answer, and no counters have to be kept in step.

*Amended by #432 (Q9), 2026-12-25:* the lowest price is that of the cheapest product that can be bought
now, or of the cheapest of all when everything in the category is sold out. The same rule gives a
product's own "від", its price filter and its place when sorted by price: the cheapest variant in
stock, or the cheapest of all when none is. Before, "від 100 ₴" could be the price of a sold-out one.

### 2026-12-24: the admin (#444)

The admin sets its pages' policy in the proxy too, with the same media origin in `img-src`. Staff's
browsers also send image files straight to storage (ADR 0015), so `connect-src` allows one more
origin: `IMAGE_UPLOAD_URL`, or the media origin when it is not set. They differ in AWS, where files
go to the bucket's own address and CloudFront serves them; the bucket then needs a CORS rule that
allows `POST` from the admin's origin, which comes with the infrastructure work (Phase 8).

### 2026-12-27: smaller copies (#648)

The worker makes each photo in 160, 400, 800 and 1200 px, as WebP, with `sharp`. This replaces the plan
of a media origin that resizes: the real shop runs without AWS (ADR 0043).

- **When:** a job every minute takes photos without copies, newest first, at most 50 per run. The same
  job covers new photos, older ones, and those an outage interrupted. Until then the original is shown.
- **Where:** beside the original, `{uuid}-400.webp`. `photo_sizes` holds one row per original with its
  widths, written after the files. The copies are deleted with their photo; the nightly sweep finds
  what is left behind.
- **The number is the shorter side** (#686, 2026-12-27; the width before): the frames are square and the
  photo fills them, so a landscape photo's 400 px wide copy was only 267 px high and looked blurred in a
  400 px frame.
- **Never enlarged:** a photo with a shorter side under 1200 px gets its last copy in its own size. A very
  long one gets a narrower last copy, because WebP ends at 16383 px (#769).
- **Colours:** quality 85, and the colour profile stays. Measured on 12 photos at 400 and 800 px, a whole
  photo's average colour moves by at most 0.3 ΔE2000; under about 1 nobody can see it. No other hidden
  data is kept (ADR 0015, #601).
- **A photo that cannot be read** (damaged, or over 51 megapixels) gets a row without widths and stays as
  it is. The job fails once, so staff get one alert, and the log names the file.
- **The originals stay,** so other sizes can be made later: raise `PHOTO_SIZES_VERSION`, and the job makes
  them again (#715; until then by deleting the rows). The older copies stay in use meanwhile.
- **`sharp` runs in the worker only** and one photo at a time. An ordinary 48 megapixel JPEG takes 2.5 s
  and 260 MB there, but a progressive JPEG or an interlaced PNG is opened whole: up to 765 MB at 50
  megapixels, and at 100 the worker ran out of its 1 GB. Hence the limit (#686).
- **A photo the worker stopped on is not opened again.** Its row is written before it is opened, with
  `started_at`; ten minutes later the job gives it up and staff get one alert. Otherwise one file could
  stop the worker every minute, and receipts, refunds and emails with it.

**On the pages (#651).** The API gives every photo its `copies` (width and address), read with one query per
list. `Photo` in `packages/ui`, used by the shop and the admin, offers them to the browser as `srcset`,
with the original as `src`: shown while there are no copies.

- **A plain `<img>` instead of `next/image`:** that asks for widths of its own choosing, and ours are files
  with fixed ones. The rest of what it did here is a few attributes.
- **`drawnWidth` must match the layout,** or the browser picks a copy that is too large or blurred. Check
  it when a grid changes.
- **Measured** on a catalog page with 24 photos of about 200 KB: 4.9 MB before; now 1.7 MB on a phone or a
  sharp screen, 0.6 MB on an ordinary one.
- Search engines and link previews still get the original.

**On AWS (#653)** CloudFront serves the photos at `images.<domain>`; only it may read the bucket
(`infra/modules/images/delivery.tf`).

- **Browsers keep a photo for a year,** with any storage: the API writes `Cache-Control` on the file.
  CloudFront could add it too, but then browsers would also keep an error for a year.
- **CloudFront asks the bucket again after a day,** so a deleted photo is offline within a day. Only
  someone who has already opened it may still have it in their browser.
- **Staging's photos are open** to anyone who knows the exact address, unlike the rest of staging: the
  names are random, and search engines are told to ignore them.
- **No firewall and no visitor logs:** only pictures the shop shows to everybody are here. Both would cost
  money, and logs would collect IP addresses.

### 2026-12-28: a large copy of products' photos (#715)

For the large view on the product page, where customers look at the weave, a product's photo also gets a copy
of 2400 px, or its own size between 1200 and 2400.

- **Apart from `copies`, as `large`:** among them, a sharp screen would load it for the product page itself.
- **Quality 75:** it is seen enlarged. Measured on generated woven cloth with noise, from 12 megapixels: 0.7
  to 2 MB, against 1.2 to 2.7 MB at quality 85. The original can have 10 MB.
- **Photos from before** get it from the same job, newest first (`photo_sizes.version`). One that cannot be
  read any more keeps the copies it has.

**The view (#715)** is our own code on the dialog of `packages/ui`, without a library: the zoomed photo is
simply larger than the area it scrolls in, so a finger, the wheel and the arrow keys move it as the browser
does. The large copy loads only when the view is opened. Pinching is never the only way: a click and the
buttons zoom too (WCAG 2.5.1).

### 2027-01-01: the first photos load at once (#795)

The first four photos of the home page's "Новинки" and of a product list load at once with high priority; the
others stay lazy. Measured on a simulated slow phone (processor 4× slower, 1.6 Mbit/s), median of 4: every
photo on the first screen is there after 1.9 s instead of 3.0 on the home page, and after 3.4 s instead of 3.9
in a list; the text comes 0.1 to 0.3 s later. With two photos it was 2.6 s and 3.9 s.

### 2027-01-02: a copy for emails (#821)

A product's photo also gets a square JPEG of 160 px, `{uuid}-email.jpg`, for emails about orders
([ADR 0062](0062-design-of-customer-emails.md)). `photo_sizes.email_copy` says whether it is there.
