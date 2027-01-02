# 0060. Photos from customers wait in a private bucket and are drawn anew

- Status: Accepted
- Date: 2027-01-02

## Context

Customers may add photos to a review, later also to a chat with the shop. Until now only staff could
upload, and every stored picture could be read by anybody who knew its address (ADR 0015). A stranger's
file may show something that must not be published, may say where it was taken, or may be made to harm
whoever opens it. Anybody may send one, also without an account.

## Decision

**A second bucket, `S3_PRIVATE_BUCKET`, that nobody outside can read.** Only the API and the worker reach
it. The setting is optional: without it customers cannot send photos, and everything else works. The app
does not start when both names are the same.

**The browser makes the photo small, and the API takes it.** At most 2000 × 2000 pixels and 2 MiB. The
API checks the size and the first bytes, and stores it under a random name that only the sender learns.

**The worker draws the photo anew** (`sharp`, WebP, at most 1600 pixels, and a small copy of 400) and
deletes the upload. Only the pixels go on: no place, time, phone or hidden contents. Nobody ever gets the
file as it was sent, staff included.

**Staff see it through a route of the API** that checks their permission for every picture. Nothing may
store the answer, and there is no link that works by itself.

**Only what staff allow is copied to the public bucket,** under the same key. Taken back, it is deleted
there. CloudFront forgets it within a day.

**The module that owns the photos keeps their keys.** `PrivatePhotos` does the rest for every module,
each with a folder of its own. A daily sweep deletes files older than a day that nothing uses.

## Consequences

- The real shop needs a second bucket, closed to the outside, before customers can send photos.
- The API holds up to 2 MiB per photo for a moment. Limits per visitor keep that small.
- A photo cannot be looked at for a few seconds after it was sent, until the worker has drawn it.
- On AWS a deleted photo can be brought back for a day, instead of 14 as in the public bucket.
- A huge picture in a small file is refused by its number of pixels, before it is opened.

## Alternatives considered

- **Forms to send the file straight to storage, as staff do (ADR 0015):** the API would carry no file. But
  the private bucket would have to take requests from every visitor's browser, and need CORS rules and
  an address of its own on the real server. Staff's photos are up to 10 MiB, these are at most 2.
- **The public bucket with names nobody can guess:** nothing to set up, but a photo staff refused would stay
  readable for whoever has its address.
- **Short-lived links for staff:** less work for the API, but a link can be passed on, and the admin's
  content policy would have to allow another address.
- **Only removing the hidden data, as for staff's photos:** keeps every pixel, but also everything a harmful
  file brings along.
