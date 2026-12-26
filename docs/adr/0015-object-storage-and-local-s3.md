# 0015. Object storage for product images, SeaweedFS for local S3

- Status: Accepted (shown on the storefront per 0027)
- Date: 2026-12-03

## Context

Staff add photos to products (#84). In AWS they live in S3 behind CloudFront (PROJECT_BRIEF
§4). Development and tests need something that behaves like S3 without AWS credentials or a
network connection, including the part that matters most here: a presigned POST policy that
limits the file's size and type. CLAUDE.md asks for this choice to be an ADR when first
needed.

What changed since the brief was written (checked on 2026-12-03; the MinIO dates come from
third-party reports, not an announcement by MinIO):

- **MinIO**, the usual answer, stopped publishing community images in October 2025, archived
  its repository in April 2026, and its Docker Hub images were removed around September 2026
  ([lobehub#9845](https://github.com/lobehub/lobehub/issues/9845),
  [Hacker News](https://news.ycombinator.com/item?id=45665452),
  [rmoff, January 2026](https://preview.rmoff.net/2026/01/14/alternatives-to-minio-for-single-node-local-s3/)).
- **LocalStack** needs an auth token since 2026.03; its free plan is for non-commercial use.
- **SeaweedFS** (Apache 2.0, active releases about weekly) is the common recommendation for a
  single-node S3 stand-in ([encore.dev](https://encore.dev/articles/run-s3-locally), rmoff).

Uploading through the API would make every image pass through a Node process and hold a
request open for the whole upload. Large shops avoid this: Shopify's Admin API hands out a
"staged upload" target (`stagedUploadsCreate`), the client uploads there, then attaches the
file to the product.

## Decision

**Storage behind an interface.** Business code depends on `ObjectStorage`
(`apps/api/src/platform/storage/`): presign an upload, read an object's size, type and first
bytes, copy an object inside storage, delete, build the public URL. `S3ObjectStorage` implements it with the official AWS SDK
v3 packages `@aws-sdk/client-s3` and `@aws-sdk/s3-presigned-post` (pinned exactly). Setting
`S3_ENDPOINT` points it at an S3-compatible server; without local keys it uses the SDK's
default credentials, which is the ECS task role in AWS.

**Two-step upload.**

1. `POST /admin/products/{id}/images/uploads` returns a presigned POST form for a key the
   server chooses: `products/{productId}/{uuidv7}.{jpg|png|webp}`. Its policy allows 1 byte to
   10 MiB, exactly the declared type (JPEG, PNG or WebP), only that key, for 10 minutes.
   Only a POST policy can limit the size; a presigned PUT URL cannot.
2. The browser sends the file straight to storage. `POST /admin/products/{id}/images` then
   checks the upload (it exists, it is under this product, it is under an hour old), copies it
   inside storage to a new key the server chooses (same shape, a fresh UUIDv7, never given a
   form), checks the copy (its size and type, and its first bytes are that image type's
   signature), inserts the `product_images` row for the copy with an audit entry, and deletes
   the upload. A file that fails the check is deleted, upload and copy.

Storage calls happen outside database transactions, so a slow storage never holds a pooled
connection. If storage does not answer within seconds, the API returns 503
`storage_unavailable` and saves nothing.

**Deleting.** The row is deleted first, then the file. If storage fails at that moment the
image is already gone for customers and the file stays behind.

**URLs.** An image's URL is `ASSETS_BASE_URL` + `/` + key: CloudFront in AWS, SeaweedFS
locally. No resizing yet.

**SeaweedFS locally and in tests.** Docker Compose and Testcontainers run the same pinned
release (`chrislusf/seaweedfs:4.55`, read from `docker-compose.yml` by the tests) with
`server -s3`. Its admin keys come from `.env` (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`),
and `docker/seaweedfs/s3.json` lets anyone read objects in the `shop-media` bucket, and do
nothing else, so the local storefront can show images. The first upload creates the bucket;
tests create it explicitly, as Terraform will in AWS.

Before choosing it we checked 4.55 against the AWS SDK's presigned POST: a file over the
limit is refused (`EntityTooLarge`), as are an empty file (`EntityTooSmall`), another type,
another key, a tampered policy, and an expired form (`AccessDenied` or
`SignatureDoesNotMatch`), and nothing is stored. The integration tests repeat these checks.

## Consequences

- The API never handles image bytes beyond reading 12 of them; uploads cost it two short
  requests.
- Local development needs a third container and five more variables in `.env`; an older `.env`
  stops `pnpm infra:up` with a message naming what to add.
- Files can be left behind: uploads that are never added, files whose delete failed, and
  images of deleted products. A sweep job (Phase 3, with the outbox and BullMQ) or an S3
  lifecycle rule removes them; nothing depends on it until then.
- A form can be reused until it expires, so within those 10 minutes the file at its key can be
  replaced, even after a check. Images therefore never point at an upload key: the checked
  bytes are a copy at a key no form can write to, so an added image cannot change. A file
  written again with the form is only a new upload, checked if it is added.
- Adding uses an upload up: adding the same key again finds nothing (`upload_missing`), and
  an image's own key is refused as an upload (`image_exists`). Two adds of one upload racing
  each other can both succeed, making two images of the same valid file; staff delete one.
- In AWS, CloudFront should send `X-Content-Type-Options: nosniff` with images, so a file
  that only claims to be an image is never run as something else. To do with the bucket and
  CloudFront Terraform, in the infrastructure phase.
- Revisit if SeaweedFS's S3 behaviour drifts from AWS in a way the tests notice, or if its
  releases stop. The interface and the tests make a switch a change of one container image.

## Alternatives considered

- **LocalStack:** closest to AWS, but needs an account token, and the free plan does not
  allow commercial use.
- **MinIO:** no maintained community image any more (see Context).
- **RustFS:** promising, but still alpha.
- **Garage:** AGPL, needs a layout and keys set up before first use, and lacks parts of the
  S3 API.
- **A real AWS development bucket:** most faithful, but needs credentials on every machine and
  in CI, and the network, for every test run.
- **Uploading through the API (multipart):** simpler, one request, but the API carries every
  byte and holds a connection for the whole upload, and size limits become our job.
- **Presigned PUT:** simpler for the browser, but cannot limit the file's size.

## Amendments

### 2026-12-23: category images (#392)

Category images use the same two steps and checks, with keys under `categories/{categoryId}/`
(ADR 0027, Amendments). `ImageUploadsService` holds the storage side for both.

### 2026-12-26: photos lose their hidden data (#601)

A photo file can say where and when it was taken and with which phone, and hold a thumbnail of the
uncropped original. Customers can download the file, so the admin removes all that in the browser
before sending it (`withoutImageMetadata` in `packages/contracts`). It leaves out whole blocks of
the file and copies the rest. The colour profile stays, and so does the orientation, alone in a new
EXIF block. A damaged file is refused before it is sent.

- **Not redrawn on a canvas**, the usual way: that compresses the picture again and converts its
  colours, and customers choose fabric by colour. `sharp` in the API would do it too, but the API
  handles no image bytes, and it is a new dependency.
- The API does not check that a file is clean: only staff can upload, and only through the admin.
- `pnpm --filter @shop/api clean-photos` cleans the photos added before this, under the same keys.
  Run it once per environment that has any; a CDN in front must then forget its copies.
- Resizing (ADR 0027) must drop this data too.
