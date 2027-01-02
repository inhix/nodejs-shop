# Architecture Decision Records

An ADR records one significant technical decision: the situation, what we chose, what it
costs us, and what else we considered. Code shows *what* the system does; ADRs explain *why*
it is built this way, so a later reader (or reviewer) does not have to guess or re-argue it.

## Rules

- One decision per ADR, written with [`template.md`](template.md).
- Numbered in the order they are accepted: `NNNN-short-title.md`.
- An accepted ADR is never edited, except for typos and its Status line. When a decision
  changes, write a new ADR and mark the old one `Superseded by NNNN`.
- Write an ADR in the same PR as the change it decides, before or with the code.
- Status is one of: `Proposed`, `Accepted`, `Superseded by NNNN`, `Deprecated`.

## Index

| ADR | Title | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | Modular monolith | Accepted |
| [0002](0002-monorepo-pnpm-turborepo.md) | Monorepo with pnpm workspaces and Turborepo | Accepted |
| [0003](0003-nestjs-on-fastify.md) | NestJS on the Fastify adapter | Accepted |
| [0004](0004-postgresql.md) | PostgreSQL as the database | Accepted |
| [0005](0005-drizzle-over-prisma.md) | Drizzle ORM over Prisma | Accepted |
| [0006](0006-redis-and-node-redis.md) | Redis 7.2 OSS with the node-redis client | Accepted |
| [0007](0007-contracts-pipeline.md) | Contracts pipeline: Zod -> OpenAPI -> generated client | Accepted |
| [0008](0008-nextjs-frontends.md) | Next.js App Router for the storefront and admin | Accepted (languages settled by 0025; cached public reads amended) |
| [0009](0009-terraform.md) | Terraform for AWS infrastructure | Accepted (who applies: 0042) |
| [0010](0010-aws-access-model.md) | AWS access model: one account, short-lived credentials only | Accepted (deploy roles settled by 0042) |
| [0011](0011-order-state-machine.md) | Order state machine | Accepted |
| [0012](0012-session-authentication.md) | Session authentication with tokens stored in Postgres | Accepted |
| [0013](0013-permission-based-authorization.md) | Permission-based authorization | Accepted |
| [0014](0014-rate-limiting.md) | Rate limiting | Accepted (partly superseded by 0016, 0017, 0024) |
| [0015](0015-object-storage-and-local-s3.md) | Object storage for product images, SeaweedFS for local S3 | Accepted (storefront display: 0027) |
| [0016](0016-count-attempts-before-checking.md) | Count sign-in attempts before checking them | Accepted |
| [0017](0017-rate-limit-keys-and-failure-modes.md) | Rate-limit keys and failure modes | Accepted |
| [0018](0018-background-jobs-and-outbox.md) | Background jobs with BullMQ and a transactional outbox | Accepted |
| [0019](0019-payments.md) | Card payments: provider interface, webhooks and reconciliation | Accepted |
| [0020](0020-shipping-nova-poshta.md) | Shipping with Nova Poshta: directory, waybills and tracking | Accepted |
| [0021](0021-fiscalization-checkbox.md) | Fiscal receipts with Checkbox | Accepted |
| [0022](0022-refunds.md) | Refunds | Accepted |
| [0023](0023-email-and-notifications.md) | Email and notifications: SES in production, Mailpit locally | Accepted |
| [0024](0024-client-ip-behind-nextjs.md) | The client IP behind the Next.js servers, and shared IPs | Accepted |
| [0025](0025-storefront-i18n-routing.md) | Storefront languages: next-intl, Ukrainian without a URL prefix | Accepted |
| [0026](0026-discount-codes.md) | Discount codes | Accepted |
| [0027](0027-storefront-product-images.md) | Product images on the storefront: originals now, resizing later | Accepted |
| [0028](0028-storefront-state.md) | Storefront state: cookies, server actions and route handlers | Accepted |
| [0029](0029-demo-environment.md) | A demo environment on Railway, apart from the AWS plan | Accepted |
| [0030](0030-visual-design-e1.md) | Visual design E1: colours, fonts and square corners | Accepted |
| [0031](0031-selling-by-length.md) | Selling by length: quantities in thousandths of a unit | Superseded by 0032 |
| [0032](0032-fabric-length-measure.md) | Fabric as a length measure beside pieces | Accepted |
| [0033](0033-product-details-and-colours.md) | Typed product details and variant colours | Accepted |
| [0034](0034-fabric-samples.md) | Fabric samples as their own kind of line | Accepted |
| [0035](0035-popular-searches.md) | Popular searches without knowing who searched | Accepted |
| [0036](0036-popular-fabrics.md) | Popular fabrics by number of buyers | Accepted |
| [0037](0037-staff-second-factor.md) | A second factor for staff, checked by the API on each session | Accepted |
| [0038](0038-staff-helper-with-claude.md) | A helper for staff that answers from the guide, with Claude | Accepted |
| [0039](0039-requests-to-the-developer.md) | Administrators send requests to the developer through the helper | Accepted |
| [0040](0040-ecs-fargate-environments.md) | AWS with ECS on Fargate: environments, sizes and cost | Accepted |
| [0041](0041-aws-network.md) | The AWS network: private tasks, two load balancers, one NAT gateway | Accepted |
| [0042](0042-releases-and-migrations.md) | Releases and database migrations on AWS | Accepted |
| [0043](0043-real-shop-on-its-own-server.md) | The real shop runs on its own server, from a private copy | Accepted |
| [0044](0044-formatted-texts.md) | Formatted texts as Markdown, written with Tiptap | Accepted |
| [0045](0045-shop-identity-at-start.md) | The shop's name, pictures and legal texts are supplied when it starts | Accepted |
| [0046](0046-error-reports.md) | Unexpected errors are reported to Sentry, without personal data | Accepted |
| [0047](0047-analytics.md) | Visits are counted with our own Umami, through the shop's server | Accepted |
| [0048](0048-settings-in-the-admin.md) | What an administrator sets for the whole shop is in one table | Accepted |
| [0049](0049-support-messages.md) | Customers' messages are stored and sent to staff by email | Accepted |
| [0050](0050-notes-on-orders.md) | Notes on orders: what the customer writes, and where it may go | Accepted |
| [0051](0051-bulk-editing-of-products.md) | Bulk editing of products: a preview, then exactly its values | Accepted |
| [0052](0052-russian-version.md) | The shop in Russian, next to Ukrainian and English | Accepted |
| [0053](0053-page-texts-in-the-admin.md) | The front page and the footer's pages are edited in the admin, in versions | Accepted |
| [0054](0054-language-of-the-admin.md) | The admin in Ukrainian and Russian, each staff member's own choice | Accepted |
| [0055](0055-back-in-stock-emails.md) | An email when a sold-out variant is back | Accepted |
| [0056](0056-sale-prices.md) | Sale prices that start and end by themselves | Accepted |
| [0059](0059-product-reviews.md) | Reviews: anybody may write one, staff check each, and only a proven purchase has the badge | Accepted |
| [0060](0060-photos-from-customers.md) | Photos from customers wait in a private bucket and are drawn anew | Accepted |

Planned topics are listed in `docs/PROJECT_BRIEF.md`, section 11.
