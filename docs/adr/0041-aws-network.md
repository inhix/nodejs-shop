# 0041. The AWS network: private tasks, two load balancers, one NAT gateway

- Status: Accepted
- Date: 2026-12-26

## Context

Customers and staff use the Next.js apps; only the Next.js servers call the API (ADR 0008).
Payment providers call the API's webhooks from the internet. The API and the worker call monobank,
LiqPay, Checkbox, Nova Poshta and others.

Rate limits depend on the customer's address, so the API must receive an `X-Forwarded-For` it can
trust (ADR 0024). That holds only if nobody outside can reach the Next.js servers or the API except
through a load balancer that appends the caller's address.

## Decision

One VPC per environment, in two availability zones, with three kinds of subnets:

| Subnets | Contain | Way to the internet |
|---|---|---|
| Public | public load balancer, NAT gateway | direct |
| Application | the ECS tasks, internal load balancer | through the NAT gateway |
| Data | Postgres, Redis | none |

**Public load balancer.** The only way in. HTTPS with a certificate from ACM; plain HTTP is
redirected. It routes by host name to the storefront and the admin. On the API's host it forwards
only `/webhooks/*` and answers everything else itself with 404.

**Internal load balancer.** The Next.js servers call the API through it (`API_URL`). It checks the
API's health and stops sending requests to a task that is being replaced.

**The client IP.** Both load balancers keep the `append` mode for `X-Forwarded-For`. `TRUST_PROXY`
is the address ranges of the public and the application subnets:

- Browser → public load balancer → Next.js → internal load balancer → API: the header arrives as
  `browser, Next.js server`. Both hops are trusted, so the browser's address counts.
- Provider → public load balancer → API: the header ends with the provider's address, which counts.

**Security groups** name each other, never address ranges:

| Target | Accepts connections from |
|---|---|
| Public load balancer | the internet, ports 80 and 443 |
| Storefront, admin | public load balancer |
| Internal load balancer | storefront, admin |
| API | both load balancers |
| Worker | nobody; its health check runs inside the task (#183 I9) |
| Postgres, Redis | API, worker, migration task |

**One NAT gateway** for both zones. S3 is reached through a gateway endpoint, which is free, so
images and image layers do not pass through the NAT gateway.

**Request IDs.** An ALB cannot remove a request header of our choice. So the API stops taking
`x-request-id` and `traceparent` from requests (step 8d, #625), instead of the load balancer stripping
them as #184 planned.

## Consequences

- The database, Redis and the tasks have no public address.
- If the NAT gateway's zone fails, customers can still browse and order cash on delivery, but card
  payments, receipts, Nova Poshta and email wait until it is moved. Queued work is retried; a
  customer who wants to pay by card sees an error.
- Every address in the trusted subnets can name any client IP. Only our own tasks and load
  balancers are there; anything else added to them must be weighed against this.
- The internal load balancer costs about 25 USD a month.
- All calls to providers leave from one fixed address, which helps if a provider wants to allow it.

## Alternatives considered

- **ECS Service Connect instead of the internal load balancer:** cheaper. AWS does not document
  what its proxy does with `X-Forwarded-For`, and our rate limits rest on that header.
- **Next.js calling the API through the public load balancer:** one load balancer less, but the
  whole API would be public, and the NAT gateway's address would appear as a hop (ADR 0024).
- **One NAT gateway per zone:** no shared point of failure, for about 40 USD a month more. A
  variable in the network module, so it can be changed later.
- **Tasks in public subnets, no NAT gateway:** saves its cost, but every task gets a public address
  and only a security group protects it.
- **Private endpoints for ECR, logs and secrets:** less traffic through the NAT gateway, but about
  9 USD a month per service and zone, which is more than the traffic costs.

## Amendments

- **2026-12-26 (#594): migrations do not reach Redis.** The table above lists the migration task for
  both stores, but it uses only Postgres, so only Postgres accepts it.
- **2026-12-26 (#598): addresses, HTTPS and who may open staging** (owner's decisions).
  - The shop is on the domain itself, with `admin.` and `api.` beside it; `www.` redirects to the
    shop. Staging has the same under `staging.`. One Route 53 zone holds them all, in a Terraform
    folder of its own, so destroying staging does not touch it.
  - HTTPS ends at the public load balancer. Behind it requests are plain HTTP, inside the VPC and
    between groups that accept only each other. HTTPS up to each task would need certificates in
    every app.
  - The storefront and the admin of staging answer only one to four listed address ranges; the
    webhooks answer everybody, because the docs we have from the payment providers name no fixed
    addresses. Their signatures are checked either way.
- **2026-12-27 (#671): the status page is public too.** The API's host also forwards the one path
  `/health/status`, so that an outside uptime service can read it. It says only what is up or down.
