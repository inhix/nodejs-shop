# 0040. AWS with ECS on Fargate: environments, sizes and cost

- Status: Accepted
- Date: 2026-12-26

## Context

The shop has four long-running processes: the API, the worker (one image, ADR 0018), the
storefront and the admin. The API keeps database connections open and the worker runs jobs all
day. One person operates everything. The region and the AWS services were chosen in the brief
(section 7); nothing but the Terraform bootstrap stack exists (ADR 0009).

This repository is public. The owner will run the real shop from a private copy of it, so
production's settings and history stay private. *Amended by #623, 2026-12-26:* that copy runs on
the owner's own server, not on AWS (ADR 0043).

The API refuses to start with `NODE_ENV=production` unless every live provider is configured, so
an environment with sandbox payments needs a mode of its own (ADR 0029 expected this).

## Decision

**Platform.** ECS on Fargate, one service per process. No Kubernetes in production.

**Environments.** One Terraform root per environment (`infra/staging`, `infra/production`) built
from the same modules in `infra/modules`, with sizes and names as variables. Nothing names this
repository, the domain or the account in code.

- **Staging** is applied from this repository, with sandbox providers and made-up data. It is on
  only while something is tested, then destroyed.
- **Production** is written, tested and planned here, but applied only from the private copy.
  *Amended by #623, 2026-12-26:* it stays here as an example and is not applied; what follows about
  production's sizes, cost and budget describes that example. Staging is unchanged.

**Sizes.**

| | Production | Staging |
|---|---|---|
| API, storefront | 2 tasks each, 0.5 vCPU, 1 GB | 1 task each, the same size |
| Admin | 2 tasks, 0.25 vCPU, 0.5 GB | 1 task, the same size |
| Worker | 1 task, 0.5 vCPU, 1 GB | the same |
| Postgres 18 | `db.t4g.small`, standby in a second zone | `db.t4g.micro`, no standby |
| Redis OSS 7.1 | 2 `cache.t4g.small` in two zones | 2 `cache.t4g.micro` |

The two tasks of a service run in different zones. These are starting sizes: the load test on
staging (step 8k) uses production's sizes for its run, and decides the final ones.

**ARM.** Tasks run on Graviton (ARM), a fifth cheaper than x86 on Fargate. CI builds the images on
GitHub's ARM runners, not with emulation.

**Cost.** From AWS's price list for `eu-central-1` of December 2026, on demand, without VAT:

| USD a month | Production | Staging, if always on |
|---|---|---|
| Fargate | 100 | 58 |
| Database | 60 | 17 |
| Redis | 53 | 26 |
| Two load balancers, public IPv4 addresses | 62 | 50 |
| NAT gateway | 41 | 38 |
| WAF, secrets | 14 | 13 |
| **Total** | **about 330** | **about 200, or 7 a day** |

Assumed for production: 50 GB through the NAT gateway, 2 million requests, a 20 GB database.
Logs, CloudFront, backups, email and Sentry come on top and depend on use.

The budget alert of 20 USD (ADR 0010) stays until staging is first applied. Then it becomes 50 USD
here, which covers about a week of staging a month, and 400 USD in the private copy.

## Consequences

- No servers to patch, and staging has production's shape because both use the same modules.
- One worker means that jobs wait while it is replaced or its zone fails. ECS starts it again and
  nothing is lost: events wait in Postgres (ADR 0018).
- Redis copies writes to its replica with a short delay, so a failover can lose the last ones. A
  job lost that way was already marked as published. How to recover it is part of step 8c.
- Staging that is off cannot receive a deployment; the release workflow has to skip it (ADR 0042).
- Problems that show only after weeks of running will not show on staging.
- Changes made in one copy of the repository have to be carried to the other by hand.

## Alternatives considered

- **Kubernetes (EKS):** more portable and very widely known, but a cluster to pay for, upgrade and
  secure, for four processes and one operator.
- **Lambda:** no idle cost, but it fits poorly with open database connections and a worker that
  never stops.
- **EC2 with Docker:** cheapest per CPU, but servers to patch.
- **Staying on Railway (ADR 0029):** cheaper and simpler. Rejected because the project is meant to
  show a production setup on AWS, and because the demo has no standby database.
- **Production from this repository:** one copy to maintain, but workflow logs and settings of a
  real shop would be public.
- **Staging always on:** finds slow problems, for about 200 USD a month.
- **One task per service and no standby database:** about 70 USD a month less, but every failure or
  database update is downtime.
- **Valkey with ElastiCache's durable mode:** no loss on failover with synchronous writes. In the
  price list only for `large` nodes and up, and it changes the engine chosen in ADR 0006. Step 8c
  looks at it again.

## Amendments

- **2026-12-26 (#602): how the database is kept** (owner's decisions).
  - Backups for 14 days, restorable to any moment. Longer would keep the data of deleted customers
    longer.
  - Two users: the owner of the tables runs the migrations, the shop's own user only reads and writes
    data. An attacker inside the API cannot drop or change tables.
  - Small updates of Postgres and Redis install themselves on Tuesday night; a new major version is
    our own change, together with `docker-compose.yml`.
  - AWS's own encryption keys. Keys of our own would add rights to manage and about 1 USD a month
    each.
  - Staging is deleted with its data. Production leaves a final backup.
  - Redis keeps a replica, not the durable mode, which costs about five times as much and needs
    Valkey 9 in cluster mode. Events lost in a failover are queued again from the outbox, which keeps
    them for 7 days: `requeue-events` (`docs/runbooks/money-problems.md`).
- **2026-12-26 (#607): deleted photos are kept 14 days**, as long as the database's backups. A restored
  database may name photos that were deleted since; without them it would show broken pictures.
- **2026-12-26 (#589, step 8d): the shop's own database user.** `setup-app-user` creates it after the first
  migration (`docs/runbooks/database-user.md`), on AWS and on any other server. In the audit log and the
  orders' status history it can only read and add. The certificates of Amazon RDS are trusted for the
  database connection only (`sslrootcert`), not for every connection the API makes
  (`NODE_EXTRA_CA_CERTS`). All integration tests run the API as this user.
- **2026-12-27 (#589, step 8e): how the services run** (owner's decisions).
  - The images are in a Terraform folder of their own (`infra/registry`), which outlives staging. The last
    10 releases of each app stay.
  - Terraform creates the services without a running copy. The first release brings the images, migrates
    the database and starts them, so there is one way to start the shop.
  - Each program has its own rights. The storefront and the admin have none in AWS and read no secret.
    The API and the worker reach the photos, but cannot delete old versions of them.
  - The API and the worker check the same settings at start, so both get the payment, receipt and Nova
    Poshta keys. Only the API gets those of the staff's helper and of GitHub.
  - A fixed number of copies, no automatic scaling: costs stay known, and step 8k shows whether it is enough.
  - Logs are kept for 30 days: enough for a customer's complaint.
  - No program may write to its disk or has special rights, so someone who breaks in can leave nothing behind.
    The storefront therefore keeps finished pages in memory only. CI starts the images the same way.
  - Nobody gets a terminal in a running service.
  - The worker's old copy stops before the new one starts; with the others it is the other way round.
  - Settings are in Terraform, keys in Secrets Manager. Terraform refuses a name it does not know, so a key
    pasted among the settings does not end up in its state.
  - Two tasks run only when needed. The release starts the **migration**, the only one that knows the
    database's owner; it also makes the limited user (`setup-app-user`). The owner starts the **operator**
    task to use a terminal, for `create-admin` and the like (`docs/runbooks/staging.md`).
  - The operator task has the worker's keys and network, and ends by itself after an hour. It is the only one
    with a writable disk, because AWS's agent for terminals needs one. Its sessions are not recorded, as
    they can show customers' data; AWS keeps who opened one.
