# 0029. A demo environment on Railway, apart from the AWS plan

- Status: Accepted
- Date: 2026-12-22

## Context

The API is done through Phase 4 and the storefront and admin are being built (Phases 5 and 6),
but nothing is deployed: nobody can click through the shop without running it locally. The
production plan is AWS (ECS Fargate, RDS, ElastiCache, S3 and CloudFront, SES), written in
Terraform in Phase 8 and applied only by a person (CLAUDE.md). That is days of work, and the
shop has no real providers yet: no Nova Poshta key, no Checkbox register, no SES identity, and
monobank only in the sandbox (#149).

The API refuses to boot with `NODE_ENV=production` unless every live provider is configured
(#185 J2), and with `NODE_ENV=development` it logs through `pino-pretty`, a development
dependency that is not in the image. The fake payment providers (`src/dev`) are removed from the
image too (#185 J14).

## Decision

We run a **demo environment on Railway**, separate from the AWS plan and never called
production:

- **Services:** `api` and `worker` (one image, ADR 0018, worker started with
  `node dist/worker.js`), `storefront`, `admin`, and the same images Docker Compose pins:
  `postgres:18.7-trixie`, `redis:7.2.17` (append-only file on a volume), `chrislusf/seaweedfs:4.55`
  for product images (ADR 0015) and `axllent/mailpit:v1.34.1` to read the emails it sends
  (ADR 0023). One region, EU West.
- **Builds:** the repository's own Dockerfiles, uploaded from a clean `git archive` of a commit
  with `railway up`; Railway does not build from the GitHub repository. Railway's builder
  rejects the Dockerfiles' pnpm cache mount (it wants its own cache ID prefix), so the upload
  drops that one flag; the images are otherwise the ones CI builds.
- **Migrations:** the API's pre-deploy command, `node dist/database/migrate.js`, never on start
  (CLAUDE.md).
- **Mode:** `NODE_ENV=test`. It is the only mode the image supports without live providers: no
  production guards, JSON logs. It turns nothing else on: `NODE_ENV` is read only by the config,
  the logger and the Checkbox register check. Without providers the demo has no card payments
  (cash on delivery only), no Nova Poshta sync or waybills, and no fiscal receipts; emails go to
  Mailpit, whose page needs a password.
- **Network:** only the storefront, the admin, SeaweedFS (public reads of `shop-media`, as
  CloudFront will) and Mailpit have public addresses. The API, Postgres and Redis are on the
  private network; the Next.js apps call the API there (ADR 0008).
- **Data:** made up. Nova Poshta cities and pickup points come from a small SQL seed (no key);
  categories and products are created through the admin API. Real customer data never goes in.
- **Secrets:** generated for the demo, kept in Railway variables, never in the repository.
- **Cost:** Railway's usage pricing on the owner's Hobby plan, a few dollars a month; the
  project is deleted when it is no longer useful (PROJECT_BRIEF §8, cost control).

How to deploy, seed and reset it: `docs/runbooks/demo-environment.md`.

## Consequences

- Anyone with the links can click through the storefront and the admin today, on the same
  images CI builds.
- It proves nothing about production: different network, no providers, no AWS. Phase 8 is
  unchanged and still owns staging and production.
- Product image uploads do not work yet: the API presigns them for `S3_ENDPOINT`, the private
  address. Settled together with the admin's image upload (6c).
- A second place runs the code, so a change that needs a new variable needs it there too
  (listed in the runbook).
- `NODE_ENV=test` in a deployed environment is unusual; if the demo outlives Phase 8 or needs
  card payments, a proper mode (for example `NODE_ENV=staging` with the sandbox providers in the
  image) is the better fix.

## Alternatives considered

- **Wait for Phase 8 (AWS):** the right production target, but nothing to click for weeks.
- **A Phase 8 staging stack on AWS now:** the same Terraform work, at AWS prices for idle
  RDS, ElastiCache and NAT.
- **Vercel for the Next.js apps, with the API elsewhere:** splits the demo across two
  platforms, and the worker needs a long-running process anyway.
- **Fake production credentials to pass the guards:** the worker would call Nova Poshta and
  Checkbox with keys that fail, filling the queues with failed jobs, and it hides what the demo
  lacks.

## Amendment (2026-12-26, #625): a mode for staging

`SHOP_ENV=staging`, next to `NODE_ENV=production`, is the proper mode this ADR expected. It takes
LiqPay sandbox keys and a Checkbox test register only, and keeps every other production rule. A
variable of its own, because libraries read `NODE_ENV` and know only `production`. Unset, the server
is the real shop and refuses sandbox keys. A monobank test token cannot be recognised at startup.
The demo keeps `NODE_ENV=test`, because it has no providers at all.
