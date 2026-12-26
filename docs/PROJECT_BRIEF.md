# Project Brief

Living document. Last updated: December 2026.
Rules for day-to-day work are in `CLAUDE.md`. Individual decisions are recorded in `docs/adr/`.

## 1. Purpose

A full-featured online shop for the Ukrainian market, built from scratch to production
standards. The project doubles as a portfolio piece that will be reviewed by senior
developers, so the process (planning, PRs, CI, documentation) matters as much as the code.

### Goals

- Correct handling of money, stock, and payments under concurrency and failure.
- Compliance with Ukrainian requirements: fiscal receipts (PRRO via Checkbox), local
  payment providers, Nova Poshta delivery, cash on delivery, Ukrainian localization.
- A clear, defensible architecture with every major choice documented in an ADR.
- Automated quality: linting, type checking, unit/integration/E2E tests, security scanning,
  and deployment through CI.
- A production-like deployment on AWS, fully defined in Terraform and proven on staging. The real
  shop runs on its own server, from a private copy (ADR 0043).

### Non-goals (for now)

- Microservices or Kubernetes in production (see section 4).
- Marketplace features (multiple sellers), subscriptions, or loyalty programs.
- A native mobile app (the API is designed so one could be added later).

### Future extensions (documented, not planned)

- **Subscriptions:** start with provider-managed subscriptions (e.g. LiqPay's built-in
  recurring payments) and react to webhooks. Only if billing rules outgrow that, move to
  merchant-initiated charges with saved card tokens, scheduled through BullMQ, with an
  idempotency key per billing period, a capped retry policy (e.g. retry after 1 and 3 days,
  notify the customer, then pause), explicit consent at signup, and easy cancellation.
- **Bulk waybill creation** for many orders at once, processed through the queue.
- **More carriers** (Ukrposhta, Meest) behind the existing `ShippingProvider` interface.
- **Meilisearch** if Postgres search stops meeting measured needs.

## 2. Users and core flows

**Customers** browse and search the catalog, manage a cart (as a guest or signed in),
check out with card payment or cash on delivery, choose a Nova Poshta branch or parcel
locker, receive a fiscal receipt by email, and track orders in their account.

**Staff (admin)** manage products, variants, categories, stock, and discount codes; process
orders through their lifecycle; create Nova Poshta waybills; issue refunds; and view basic
sales reports.

## 3. Architecture overview

A **modular monolith**: one NestJS API with strict module boundaries, one background worker
sharing the same codebase, and two Next.js frontends.

```mermaid
flowchart LR
    Customer((Customer)) --> Storefront[Storefront - Next.js]
    Staff((Staff)) --> Admin[Admin - Next.js]
    Storefront --> API[API - NestJS]
    Admin --> API
    API --> PG[(PostgreSQL)]
    API --> Redis[(Redis)]
    Worker[Worker - BullMQ] --> PG
    Worker --> Redis
    API --> S3[(S3 images)]
    Mono[plata by mono] -- webhooks --> API
    LiqPay[LiqPay] -- webhooks --> API
    Worker --> Checkbox[Checkbox PRRO]
    Worker --> NP[Nova Poshta API]
    Worker --> SES[AWS SES]
```

### API modules

catalog, cart, checkout, orders, payments, inventory, users, shipping, fiscalization,
notifications. Modules communicate only through exported services or domain events, never
through each other's tables.

### Why NestJS and Next.js together

NestJS is the backend: all business logic, database access, payments, webhooks, and
background jobs. Next.js is the frontend: server-rendered pages for speed and SEO. Business
logic stays in one backend shared by both frontends (and any future client), long-running
workers live outside the web framework, and the backend can be tested and scaled
independently. Frontends only render and call the API through the generated typed client.

### Repository layout

```
shop/
├── apps/
│   ├── api/              # NestJS API + BullMQ worker
│   ├── storefront/       # Next.js (customers)
│   └── admin/            # Next.js (staff)
├── packages/
│   ├── contracts/        # Zod schemas, OpenAPI generation
│   ├── api-client/       # Generated typed client
│   ├── ui/               # Shared components (planned)
│   ├── config-eslint/
│   └── config-ts/
├── infra/                # Terraform (optional k8s/ bonus later)
├── docs/
│   ├── PROJECT_BRIEF.md
│   ├── adr/
│   ├── vendor/           # Official API docs: monobank, LiqPay, Checkbox, Nova Poshta
│   ├── runbooks/
│   └── architecture.md
├── .github/              # workflows, PR template (CODEOWNERS planned)
├── .claude/              # Claude Code settings and hooks
├── docker-compose.yml
├── CLAUDE.md
└── README.md
```

## 4. Technology stack and rationale

### Core

| Layer | Choice | Rationale |
|---|---|---|
| Runtime | Node.js 26 LTS | Current LTS line, supported until 2029. Pinned via `.nvmrc` and `engines`. |
| Language | TypeScript, strict | Baseline for professional Node projects. |
| Repo | pnpm workspaces + Turborepo | Shared contracts and types across apps; cached builds. |
| Backend | NestJS (Fastify adapter) | Enforced structure (modules, DI, guards, pipes) keeps code consistent across many AI-assisted sessions. DI makes provider interfaces and test fakes natural. Fastify removes the performance concern. |
| Database | PostgreSQL | Transactional DDL (failed migrations roll back fully), JSONB for category-specific product attributes, constraints that enforce rules in the database, strong search (full-text + `pg_trgm`). |
| ORM | Drizzle (+ drizzle-zod) | Typed access to more Postgres features: row locking for checkout, full-text and JSON queries for search, grouping and joins for admin reports, without falling back to raw SQL. Predictable one-to-one mapping to SQL; no code generation step. |
| Cache, rate limits, queues | Redis 7.x + BullMQ | Industry standard. Runs background jobs, provides shared rate limiting across instances, and caches selected lookups. Valkey was considered (cheaper on ElastiCache, protocol-compatible); Redis chosen for recognition and ecosystem. |
| Contracts | Zod -> OpenAPI -> generated client | One source of truth for request/response shapes across API and frontends. API docs via Scalar. |
| Auth | Session tokens stored in Postgres, Argon2, permission-based RBAC | Opaque tokens in an httpOnly cookie held by Next.js; instant revocation; keeps working during a Redis outage. ADRs 0012, 0013. |
| Search | Postgres full-text + `pg_trgm` | Typo-tolerant search without extra infrastructure. Postgres has no Ukrainian dictionary (checked on 18.7), so words match by their start and `pg_trgm` covers word endings and typos (#82). Meilisearch only if measured need arises. |

### Frontend

| Area | Choice |
|---|---|
| Storefront | Next.js App Router, Tailwind, shadcn/ui; server components and ISR for catalog pages |
| Admin | Next.js server components and server actions; plain tables, because the API filters and pages (TanStack Table or Query only if a screen needs it, #323) |
| Forms | Plain forms posting to server actions, checked with the shared Zod schemas, so most work without JavaScript; React Hook Form was planned and is not used |
| i18n | next-intl; `uk` default, `en` second |
| Email templates | Plain functions in the API that return text and HTML (ADR 0023) |

### Alternatives considered (summary)

- **Express / Fastify alone / Hono / AdonisJS** instead of NestJS: less enforced structure,
  or smaller ecosystem.
- **MySQL** instead of PostgreSQL: viable, but weaker for transactional migrations, JSON
  attributes, and flexible search.
- **Prisma** instead of Drizzle: easier learning curve, polished migrations, nested writes;
  rejected because checkout locking, advanced search, and reporting would require raw SQL.
- **Valkey** instead of Redis: cheaper on AWS and fully compatible; Redis kept as the
  recognized standard.
- **Kubernetes (EKS)**: same orchestration benefits as ECS Fargate with far more operational
  overhead and a fixed control-plane cost. Not justified at this scale.

## 5. Ukraine-specific integrations

| Need | Choice | Notes |
|---|---|---|
| Card payments (primary) | plata by mono | In-house typed client from official docs (no official Node SDK). ECDSA-signed webhooks verified against the published public key. Supports holds. |
| Card payments (second) | LiqPay | Second adapter proves the `PaymentProvider` abstraction. Own client; signature scheme per LiqPay docs. |
| Cash on delivery | Order state machine branch | COD orders skip `pending_payment`; paid on parcel collection. Needs fraud limits (phone verification, per-customer limits, shorter reservations). |
| Fiscal receipts | Checkbox API | Legally required for card payments. Queued, idempotent, retryable jobs. Sale receipts on payment, return receipts on refund. Confirm obligations with an accountant. |
| Delivery | Nova Poshta API | Branch/locker directory cached in Postgres and synced nightly; waybill (TTN) creation from admin; tracking via polling job. Behind `ShippingProvider` so Ukrposhta/Meest can follow. |
| Currency & formatting | UAH in kopiykas | `Intl.NumberFormat('uk-UA')` for display; currency field kept for future EUR/USD. |
| Phones | libphonenumber-js | Normalized to E.164 (`+380...`); required by Nova Poshta. |
| Legal pages | Public offer, terms, privacy policy | Required by acquirers before merchant approval; reflect Ukrainian personal data law. |

Acquirers review the live site before approving a merchant account, so start onboarding in
parallel with development. Sandboxes are sufficient for building and demoing.

## 6. Domain model and key engineering decisions

### Core entities

users, sessions, addresses; categories, products, product_variants (SKU,
price, JSONB attributes), product_images; stock_levels, inventory_reservations; carts,
cart_items; discount_codes, discount_redemptions; orders, order_items (with price and name
snapshots), order_status_history; payments, payment_events (processed webhook IDs), refunds;
shipments, delivery_cities, pickup_points; fiscal_receipts; outbox_events;
audit_log.

The full ERD, table ownership per module, and key constraints are in `docs/architecture.md`.

### Order state machine

Card orders go `pending_payment -> paid -> fulfilling -> shipped -> delivered -> completed`;
COD orders start at `confirmed` and skip payment. An order completes when the return period
after delivery ends. A failed payment leaves the order in `pending_payment` so the customer
can retry or switch to COD. Cancellations, returns and refunds are side branches; every
refund passes through `refund_pending`, which blocks fulfilment and shipping until the
refund is confirmed. States, transitions and triggers are defined in
[ADR 0011](adr/0011-order-state-machine.md) and enforced in one place in the orders module.

### Decisions reviewers will probe

- **Overselling:** stock is reserved in a transaction with row locking; reservations expire
  through a scheduled job.
- **Money:** integers in kopiykas plus currency code; totals always computed server-side.
- **Price changes:** order items snapshot prices, so catalog edits never alter past orders.
- **Duplicate or late webhooks:** signature verification, stored event IDs, and stale-update
  checks make processing idempotent and order-safe.
- **Lost side effects:** the transactional outbox guarantees emails, receipts, and stock
  updates happen even if the process crashes mid-flow.
- **Lost webhooks:** a scheduled reconciliation job asks the provider about every card payment
  attempt still open a couple of minutes after it started (and about retired attempts whose
  payment page could still take money), and applies the answer as if the webhook had come.
- **Failed payments:** never retried automatically. The customer decides whether to try again,
  use another card, or switch to cash on delivery.
- **External outages:** Checkbox, Nova Poshta, or SES failures are retried by queued jobs and
  never block checkout. The order is recorded first and follow-up work completes afterward
  (eventual consistency).
- **Direct vs. queued:** if a person is waiting for the result (payment link, a single
  waybill from the admin panel), the API calls the service directly; if the work is a
  consequence of something that already happened (receipts, emails, tracking, directory
  sync), it goes through the queue. Full list in `CLAUDE.md`.
- **Scaling:** stateless API (sessions in Postgres), horizontal scaling on ECS, read replicas
  if needed.

## 7. Infrastructure (AWS, eu-central-1)

This is the AWS setup, for staging. The real shop does not run on it (ADR 0043).

| Need | Service |
|---|---|
| Containers | ECS on Fargate: api, worker, storefront, admin as separate services |
| Image registry | ECR |
| Database | RDS for PostgreSQL with automated backups and point-in-time recovery |
| Cache and queues | ElastiCache for Redis OSS (7.x) |
| Product images | S3 + CloudFront, presigned uploads |
| Email | SES (domain verification: SPF, DKIM, DMARC; production access request) |
| Secrets | Secrets Manager, injected by ECS as environment variables (no AWS SDK in the app) |
| Traffic and TLS | Public and internal ALB, Route 53, ACM (ADR 0041) |
| Protection | AWS WAF |
| Observability | CloudWatch, OpenTelemetry via AWS Distro collector, Pino logs, Sentry |
| Infrastructure as code | Terraform, state in S3 with native locking, modules per concern |

**Why ECS Fargate:** container orchestration without managing servers. Lambda fits poorly
with persistent DB connections and long-running workers; EKS adds cost and operational
overhead; EC2 means patching servers.

**Why RDS over Aurora:** proportionate cost at this scale; migration path exists.

**Security:** containers in private subnets, only the load balancer is public;
least-privilege IAM role per service; secrets injected at runtime; no long-lived AWS keys
(GitHub Actions uses OIDC).

**Cost control:** AWS Budgets alerts from day one; staging torn down when unused; one NAT
gateway (ADR 0041); monthly estimate in ADR 0040. Single AWS account with separate environments;
multi-account via Organizations noted as the larger-scale approach.

**Container images:** each app's Dockerfile is added in the PR that creates the app, so CI
builds and scans real images from day one. Multi-stage builds, `turbo prune --docker`,
Next.js standalone output, pinned Node 26 base image, non-root user. API and worker share
one image with different start commands.

**Version consistency:** Postgres and Redis use the same pinned major versions in Docker
Compose, Testcontainers, and AWS (ElastiCache for Redis OSS is on the 7.x line). No `latest`
tags anywhere.

**Kubernetes:** not used in production. An optional Helm chart and local kind/k3d setup in
`infra/k8s/` may be added after the core project is complete.

## 8. Testing strategy

| Level | Tools | Scope |
|---|---|---|
| Unit | Vitest | Services, pure domain logic, state machine, signature verification |
| Integration | Fastify `inject()` + Testcontainers | Every endpoint against real Postgres and Redis, including authorization failures |
| External APIs | MSW / nock + signed webhook simulator | monobank, LiqPay, Checkbox, Nova Poshta |
| End-to-end | Playwright + axe | Browse -> cart -> checkout -> order visible in admin; accessibility checks |
| Load | k6 | Catalog and checkout endpoints; results documented |

Critical scenarios with dedicated tests: concurrent purchase of the last item, duplicate
webhooks, payment failure, reservation expiry, Checkbox outage with later retry, COD expiry,
refund producing a return receipt.

Caching is added only where measured. At least one real case (e.g. Nova Poshta branch
lookups or the category menu) is cached in Redis, with before/after response times recorded
in the docs.

Coverage thresholds are enforced in CI for core modules (checkout, payments, orders,
inventory, fiscalization), not chased to 100% everywhere. They live in
`apps/api/vitest.config.ts` and are only ever raised.

## 9. Development process

- **Git:** trunk-based, short-lived branches, protected `main`, squash merges, signed commits.
- **Commits:** Conventional Commits enforced by commitlint.
- **PRs:** every change via PR with template (what, why, how tested, screenshots); CI must
  pass. CODEOWNERS is planned, not yet in place.
- **Planning:** GitHub Projects; epics per phase; issues with acceptance criteria; PRs close
  issues.
- **Releases (planned, not yet in place):** semantic-release or Changesets; generated
  CHANGELOG and tags.
- **Quality tooling:** ESLint (flat config, typescript-eslint), Prettier, Husky + lint-staged.
- **CI/CD (GitHub Actions):** in place: install -> format check -> lint -> typecheck -> tests
  (unit and integration, with coverage limits) -> build -> Docker build + Trivy scan; static Terraform checks (fmt,
  validate, mock-provider tests, tflint, Trivy) without AWS credentials. Planned, not yet in
  place: `terraform plan` on PRs once the bootstrap stack is applied; releases to staging and
  the real shop (Phase 8, ADR 0042 and 0043).
- **Security scanning:** CodeQL, Renovate, Trivy.
- **Local development:** Docker Compose with Postgres, Redis 7.x and SeaweedFS as local S3
  (ADR 0015); Cloudflare Tunnel for receiving real sandbox webhooks. Local SES emulation is
  chosen in an ADR when first needed: LocalStack now requires an account and auth token, and
  its free plan is non-commercial only.

### Definition of Done

Typed and linted; unit and integration tests; OpenAPI updated; migration included if the
schema changed; docs or ADR updated if behavior or decisions changed; CI green.

### Working with Claude Code

- `CLAUDE.md` holds the rules; this brief holds the context.
- Plan mode for every non-trivial task; one issue per branch per PR; every diff reviewed by
  a human before merging.
- Official vendor docs in `docs/vendor/` so integrations are built from specs, not memory.
- A PreToolUse hook (`.claude/hooks/guard-bash.mjs`) and the permissions in
  `.claude/settings.json` block `terraform apply`/`destroy`, force-pushes, pushes to `main`,
  mutating AWS commands, and other dangerous shell commands. Lint, typecheck, and tests are not run by Claude Code
  hooks; they run in the git `pre-commit` hook (lint-staged) and in CI. Post-edit hooks for
  them are planned, not yet in place.
- Orca is used for parallel worktrees once work splits into independent issues (from
  Phase 2 onward); foundation work is sequential.

## 10. Roadmap

### Phase 0 PR order

Each step is its own issue and PR, in this order, because each depends on the previous one:

1. Monorepo and tooling (pnpm, Turborepo, TS configs, ESLint, Prettier, Husky, commitlint,
   Node 26 pinned via `.nvmrc`, `engines`, `packageManager`)
2. Docker Compose for local infrastructure (Postgres, Redis 7.x)
3. CI pipeline, then its checks required by the `main` ruleset
4. NestJS API skeleton (health check, config validation) with its Dockerfile
5. Next.js storefront and admin skeletons, each with its Dockerfile
6. Shared contracts package and initial ADRs

AWS account setup, Terraform state bootstrap, and GitHub OIDC follow once the code
foundation is in place.

### Phases

Status as of December 2026, from the merged PRs in `git log`.

| Phase | Focus | Key deliverables | Status |
|---|---|---|---|
| 0. Foundations | Tooling and pipeline | Monorepo, TS/ESLint/Prettier/Husky/commitlint, Docker Compose, CI, branch protection, Renovate/CodeQL, AWS account with MFA and budgets, Terraform state bootstrap, GitHub OIDC, initial ADRs | Done |
| 1. Domain modeling | Data and contracts | ERD, order state machine, Drizzle schema and first migrations, Zod contracts, OpenAPI + Scalar | Done |
| 2. Backend core | Auth and catalog | Sessions, RBAC, rate limiting, catalog CRUD, search, S3 presigned uploads, Problem Details errors, request IDs, config from Secrets Manager | Done (config from Secrets Manager waits for deployment, Phase 8) |
| 3. Checkout and payments | The hard part | Guest/user carts and merge, stock reservation with locking, mono adapter, LiqPay adapter, idempotent webhooks, outbox, reservation expiry, payment reconciliation job, signed webhook simulator | Done |
| 4. Orders and integrations | Post-purchase | Order management, refunds, discount codes, audit log, Checkbox fiscalization, Nova Poshta waybills and tracking, SES email (with email verification, then required to promote an account to staff or admin, #88) | Done (phone verification and a time limit on COD stock holds wait for an SMS vendor decision, #344) |
| 5. Storefront | Customer UI | Catalog, product pages, cart, checkout with Nova Poshta picker and payment choice, account, i18n, SEO, accessibility | Done (#307): catalog and product pages, cart, sign-in and password recovery, checkout (Nova Poshta pickup points, card or cash on delivery, discount codes), the order page (pay again, pay on delivery instead, cancel, buy again), the account (orders, password, devices), home page and SEO, legal and info pages (drafts to review before launch, #184), Playwright smoke tests with axe. Follow-ups, the design pass first: #344 |
| 6. Admin | Staff UI | Dashboard and reports, products, orders, waybills, customers, discounts | Done (#323): orders, waybills, categories, products, users, discount codes, searches, overview and reports, label printing, Playwright tests, and a helper for staff with Claude (#549) |
| 7. Hardening | Quality and security | Playwright E2E, coverage thresholds, second factor for staff, OWASP review, k6 load tests, index tuning, measured Redis caching | Done (#446): coverage thresholds, the second factor for staff, load tests and faster catalog queries, limits per IP, end-to-end tests of every way to buy, and the OWASP review ([security-review.md](security-review.md)) |
| 8. Deployment | Production | Full Terraform stack, ECS services, WAF rules, IAM review, migration pipeline, staging and production, alarms, graceful shutdown, health checks | In progress (#589): plan and ADRs 0040–0042; the network and the data stores next, the rest after the Phase 7 security fixes. The real shop runs on its own server, from the owner's private copy (ADR 0043) |
| 9. Growth | Features beyond the core shop | Search engine basics, the shop's own name and texts, a Russian version, customer support, reviews, sale prices and more, one at a time | In progress (#615) |
| 10. Presentation | Polish | README with demo and test credentials, architecture diagrams, notable decisions, runbooks, known limitations | Not started |
| Bonus | Optional | Helm chart and local Kubernetes setup | Not started |

## 11. Planned ADRs

ADRs are numbered in the order they are accepted; the index is `docs/adr/README.md`.
Accepted so far: modular monolith, monorepo with pnpm and Turborepo, NestJS on Fastify,
PostgreSQL, Drizzle over Prisma, Redis and node-redis, contracts pipeline, Next.js frontends,
Terraform, AWS access model, order state machine, session authentication, permission-based
authorization, rate limiting, object storage with SeaweedFS as local S3, sign-in attempt
counting, rate-limit keys and failure modes, background jobs and the outbox, card payments
(mono + LiqPay, in-house clients), shipping with Nova Poshta, fiscal receipts with Checkbox,
refunds, email and notifications (SES, Mailpit locally), the client IP behind the Next.js
servers, storefront languages with next-intl, discount codes, storefront product images,
storefront state (cookies, server actions, route handlers), the demo environment, the visual
design, selling fabric by length, product details and colours, fabric samples, popular searches,
popular fabrics, a second factor for staff, a helper for staff with Claude, requests to the
developer, ECS on Fargate (no Kubernetes in production), the AWS network, releases with
migrations, and the real shop's own server.

Planned topic: local AWS emulation (beyond SeaweedFS and Mailpit).

## 12. Open questions

- ~~Legal entity and fiscal obligations; COD receipts~~: answered 2026-12-19 (a ФОП; COD orders
  need our own receipt), see ADR 0021 "Accountant's answers".
- Exact product categories and attributes for the seed catalog.
- ~~Whether staging runs continuously or on demand~~: on demand (ADR 0040).
- Final domain name (needed for sending email and acquirer onboarding).
- Where the real shop's server is (ADR 0043).
