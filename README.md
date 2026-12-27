# nodejs-shop

[![CI](https://github.com/inhix/nodejs-shop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/inhix/nodejs-shop/actions/workflows/ci.yml)

A production-grade e-commerce shop for the Ukrainian market: a NestJS modular monolith with
Next.js storefront and admin apps, in a pnpm + Turborepo monorepo.
See [`docs/PROJECT_BRIEF.md`](docs/PROJECT_BRIEF.md) for scope, stack, and roadmap.

## Status

- **Done:** the API with checkout, card payments (monobank, LiqPay), refunds, Checkbox receipts,
  Nova Poshta waybills and tracking, and emails; the storefront (roadmap Phases 0–5).
- **In progress:** the admin (Phase 6; its pages are built, end-to-end tests are missing) and
  hardening (Phase 7). The payment, receipt and delivery code has run against test or fake
  services only, except LiqPay's sandbox; monobank's sandbox test is open (#149).
- **Not started:** production on AWS (Phase 8): `infra/` holds only the bootstrap stack (state
  bucket, cost alerts, GitHub OIDC). A demo with made-up data can run on Railway
  ([ADR 0029](docs/adr/0029-demo-environment.md)).

Phase-by-phase status is in the roadmap, [`docs/PROJECT_BRIEF.md`](docs/PROJECT_BRIEF.md) §10.

## Getting started

New machine with nothing installed? Follow [`docs/getting-started.md`](docs/getting-started.md):
it covers installing the tools on macOS, Linux, and Windows (WSL2), checking that everything
works, and troubleshooting.

Requirements: Node.js 26 (version in `.nvmrc`), pnpm (version pinned in `package.json`), and
Docker with Docker Compose.

```sh
nvm use            # or fnm use / volta; any tool that reads .nvmrc
pnpm install       # also installs the git hooks
cp .env.example .env
pnpm infra:up      # Postgres, Redis, SeaweedFS (S3) and Mailpit on localhost, waits until healthy
pnpm db:migrate    # creates the tables
pnpm lint
pnpm typecheck
pnpm dev           # API :3000, storefront :3001, admin :3002, worker :3003 (or the next free slot)
```

A new database has no products: create an admin and add some in the admin app, see
[`docs/getting-started.md`](docs/getting-started.md) ("Create an admin account"). The API reference
is at `/docs` on the API port.

`pnpm dev` picks free ports: if any of 3000-3003 is taken by another checkout or program, it uses
3100-3103, then 3200-3203, and prints the links in the console. `pnpm dev:urls` shows them again.
On a moved slot, `PUBLIC_API_URL` and `STOREFRONT_URL` move with it, so payment webhooks and
returns reach this checkout; set them in the shell (a tunnel URL, say) to override that.
If this checkout already runs `pnpm dev` (or a frontend's `next dev`), a second `pnpm dev` starts
nothing: it prints the running links and how to stop that run, because Next.js allows only one
dev server per app folder.

Check the API with `curl http://127.0.0.1:3000/health/ready`: it reports Postgres and Redis
separately and returns 503 when Postgres is unreachable.

`pnpm infra:down` stops the containers and keeps data. `pnpm infra:reset` stops them and
**deletes** the local database volume.

## Repository layout

```
apps/        api (NestJS), storefront and admin (Next.js), e2e (Playwright, k6)
packages/    contracts (Zod + OpenAPI), api-client (generated), ui (shadcn/ui), next-session (sign-in of
             both Next.js apps), staff-guide (the admin's written guide), error-reports, config-ts, config-eslint
infra/       Terraform: bootstrap stack (state, cost alerts, GitHub OIDC); see infra/README.md
docs/        project brief, ADRs, vendor API docs, runbooks
```

## Contributing

Every change goes through an issue and a pull request. Commits follow
[Conventional Commits](https://www.conventionalcommits.org/) with a required scope, e.g.
`feat(cart): merge guest cart on login`. See [`CLAUDE.md`](CLAUDE.md) for the full rules.
