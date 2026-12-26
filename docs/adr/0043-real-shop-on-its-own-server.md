# 0043. The real shop runs on its own server, from a private copy

- Status: Accepted
- Date: 2026-12-26

## Context

ADR 0040 and ADR 0042 planned production on AWS, started from a private copy of this repository. The
owner has decided that the real shop will not run on AWS. AWS stays as a part of the project to show,
proven on staging.

This repository is public while people should be able to see it, and becomes private later. The
real shop's server, settings and identity must not be public at any time. One person builds and
operates everything, so the way from a finished feature to the running shop has to be simple.

The server is not chosen yet.

## Decision

**Two repositories with the same code.** This one is where the shop is developed. The private copy
runs the real shop. It has two branches:

- `main` is an exact copy of `main` here. A workflow in this repository pushes every change to it at
  once (step 8s in #589). Nothing is ever committed to it there, so the push cannot conflict. It is
  never forced, and never `git push --mirror`, which would delete the other branch.
- `production` is what the server runs: a release from here, plus files of its own.

**Changes go one way, from here to the private copy.**

- Features and fixes are made here, tested here, and merged into the `production` branch.
- That branch only adds files, in a folder of its own (`production/`): the server's setup, the
  shop's logo and icons, the final legal texts. It does not edit files that exist here. What has to
  differ is a setting with a neutral default.
- Migrations are created only here. Two histories would clash, and the migrator refuses a database
  whose history does not match.
- Nothing is ever pushed from the private copy to this repository. Its `upstream` remote has no
  push address.
- Passwords and keys are in neither repository's files.

**The `production` branch takes releases, not every commit.** A release is a version tag here,
with notes: new settings, and whether going back is safe. Security fixes are taken at once, everything
else when it is worth an update. Merging a release and deploying it are both done by hand.

**An update of the real shop** keeps the order of ADR 0042: back up the database, build the images,
stop the worker, run the migrations from the new API image, start the API, then the worker, the
storefront and the admin. The backup is new: the database has no managed one here.

**Going back** means starting the previous images without running their migrations, one release at
most, and only if the notes say that it is safe. Otherwise the fix is a new release.

**AWS** is proven once on staging. The Terraform code for production stays as an example and is not
applied.

**When this repository no longer has to be public,** development moves to the private copy, and the
one-way rule ends with it.

## Consequences

- The shop must run without any AWS service. Photos already can, with any S3-compatible storage. Email
  cannot: production accepts only SES, so it needs a second sender.
- What AWS would have managed becomes the owner's work: updates of the server, HTTPS, backups and
  trying to restore them, monitoring, free disk space. One server also means that the shop is down
  while it is.
- This repository holds a key that can write to the private one. Whoever takes over this repository
  could change the code there, but not the running shop, because nothing deploys by itself.
- Every change is public before the real shop has it. Security problems are therefore fixed and taken
  over quickly, and are not described here before that.
- A merge has no conflicts as long as the `production` branch only adds files. Each edit of a shared file
  there costs work in later updates.
- Checks that have passed here need not run again in the private copy, where CI minutes are limited.

We would revisit this if the shop outgrows one server.

## Alternatives considered

- **Production on AWS from the private copy (ADR 0040):** managed and with a standby, for about 330 USD
  a month. The owner does not want the real shop there.
- **A private repository with only the server's setup, running images published from this one:** no
  merging, and the server runs exactly what was tested here. Rejected by the owner as more complicated
  than two equal repositories, and it would have to be rebuilt when this one becomes private. Publishing
  images can still be added later.
- **Production straight from this repository:** nothing to keep in step, but the server's setup and the
  logs of its deployments would be public.
- **Making this repository private now:** simplest of all, but it is still meant to be seen.
