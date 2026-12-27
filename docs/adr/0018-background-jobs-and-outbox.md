# 0018. Background jobs with BullMQ and a transactional outbox

- Status: Accepted
- Date: 2026-12-09

## Context

Phase 3 adds the first work that must happen after a request ends:
- consequences of a state change: emails, fiscal receipts, stock updates, refunds;
- scheduled jobs: reservation expiry, payment reconciliation, deleting expired sessions
  (ADR 0012), sweeping orphaned images (ADR 0015).

CLAUDE.md fixes the rules: side effects go through a transactional outbox and queued jobs; a
failing external service never blocks or loses an order; jobs are idempotent, retry a bounded
number of times with backoff, and leave failures visible; checkout keeps working when Redis is
down.

**The problem the outbox solves.** If a request commits an order and then pushes a job to
Redis, a crash or a Redis outage between the two loses the job. Pushing first and committing
second can run a job for an order that never committed. Writing the event in the same Postgres
transaction as the state change, and moving it to the queue afterwards, removes both failure
modes. This is the transactional outbox pattern (Chris Richardson, microservices.io), used by
Debezium-based pipelines and by in-process relays alike.

ADR 0006 chose Redis with the node-redis client and noted that BullMQ supports it. BullMQ
6.7.13 lists `redis` (≥ 5) and `ioredis` as optional peer dependencies; we have `redis` 5.12.4.
Nothing queues jobs yet: there is no worker process and no scheduler.

## Decision

### Library and process

- **`bullmq`**, used directly through a thin module in `apps/api/src/platform/queue/`, on the
  existing node-redis client. Not `@nestjs/bullmq`: the extra layer adds little, and the rest of
  the code wires providers explicitly. The exact version is pinned in 3c after the 7-day check.
- **One worker process**, `node dist/worker.js`, from the same Docker image as the API (CLAUDE.md).
  It is a Nest application context without HTTP. It runs the job processors, the scheduled jobs
  and the outbox relay. The API process only writes outbox rows; it never processes jobs.
- **Scheduled jobs** are BullMQ job schedulers (`upsertJobScheduler`), registered when the
  worker starts. Running several workers is safe: a scheduler fires once per interval, not once
  per worker. The running worker checks every 5 minutes that each scheduler still exists and
  puts back any Redis lost (a restart without persistence, a failover, a flush), because BullMQ
  only schedules the next run when it fetches the current one (#183 I1). That check never removes a
  scheduler the running code does not declare: during a rolling deploy it belongs to the other
  version. Only the sync at start removes stale ones (#198 L1).
  - *Amended by #581, 2026-12-26:* the sync at start leaves a scheduler alone when its time, time
    zone and job options are the ones in the code and its next run is still in Redis. Updating it
    would remove that run and plan the next one from now: a daily run overdue at that moment would
    be lost. A deploy that changes a schedule still loses its overdue run.
- **Worker health.** The health endpoints start before anything else, so a worker that cannot
  reach Redis still answers `/health/live`, logs why, and keeps trying (#183 I6).
  `/health/ready` answers 503 unless Postgres and Redis answer, every queue worker runs, every
  scheduler is in Redis, and the outbox relay finished a pass in the last 2 minutes (#183 I1,
  I5).
- **Job data is validated with Zod** when a job is processed, like any external input. A job
  that fails validation goes straight to failed, without retries. A job no handler knows is
  retried like any failure: during a rolling deploy an older worker may take a job a newer
  version added, and the retries (about 21 minutes) reach a worker that has its handler
  (#183 I2).
- **Changing an event or a job safely (#183 Q2, #185 Q1):**
  - an event's consumers ship before its producer runs in production. Until a consumer exists,
    the relay marks the event published and retention deletes it, so it is lost to a consumer
    added later. Types without a consumer are listed in `events-without-consumer.ts`, checked by
    a test, and that list must be empty at launch (#184);
  - payload changes are additive: new fields optional at first, and consumers deployed before
    producers send them, because every worker of the old version still validates strictly;
  - a renamed or removed scheduled job keeps its old name in `RETIRED_SCHEDULES`, so a worker
    of the old version that restores its schedule during the deploy does not leave it behind.

### Queues

One queue per consuming module: `notifications`, `fiscalization`, `payments`, `orders`,
`inventory`, `shipping`, `catalog` (#643), `housekeeping`. A slow or failing provider then fills only its own
queue: a Checkbox outage never delays order emails.

Concurrency is set per queue, in `QUEUE_CONCURRENCY` next to the queue names in `queues.ts`: the
number of jobs one worker process runs at once from that queue (with several workers, multiply).
Every queue must be listed, so a new one makes the choice explicitly. BullMQ gives a job to one
worker at a time, so a value above 1 only runs different jobs side by side; it is raised only
where those jobs cannot get in each other's way.

- `notifications`: 5. Each job sends one email under its own dedup key, unique in
  `email_messages` (ADR 0023), so parallel jobs never share a row; SES throttling is retried.
- `fiscalization`: 1. Checkbox blocks a register for 5 s above 2 receipts a second, and the shift
  lock covers only opening and closing the shift (ADR 0021).
- `payments`: 1. Refunds are not yet safe to run side by side.
- `shipping`: 1. Nova Poshta rate-limits its API (ADR 0020).
- `catalog`: 5 (#643). Messages to the storefront, which may repeat or change order.
- `orders`, `inventory`, `housekeeping`: 1. Scheduled catch-up jobs; parallelism gains nothing.

### Outbox

- **Table** `outbox_events` (platform module, as drawn in `architecture.md`). Each row stores the
  event type, the aggregate type and ID, a Zod-validated payload, `published_at`, and `next_attempt_at`, set only when Redis refused the
  row on its own (#230). (Attempts
  are BullMQ's, per job; the row has no attempt count.)
  It has a partial index on `created_at WHERE published_at IS NULL`.
- **Writing.** `OutboxService.write(event, tx)` is called inside the transaction that changes
  the state. An event exists only if its state change committed.
- **Relay.** It runs in the worker and polls every second:
  1. select up to 100 unpublished rows `FOR UPDATE SKIP LOCKED`, oldest first;
  2. add one job per consumer of each event, in a single round trip;
  3. set `published_at`.

  `SKIP LOCKED` lets several workers relay at once without taking the same rows.
- **One job per consumer.** A code-defined routing table maps each event type to its consumers.
  Each consumer gets its own job in its module's queue, with the job ID `{eventId}.{consumer}`.
  So each consumer retries on its own, and one consumer's failure never re-runs another.
  BullMQ ignores an add whose job ID already exists. If the relay crashes after adding jobs but
  before setting `published_at`, the next run adds them again harmlessly. (BullMQ rejects custom
  IDs with a single `:`, hence the dot.)
- **Retention.** A daily housekeeping job deletes published rows older than 7 days. Unpublished
  rows are never deleted. Any older than 5 minutes are logged as an error, because the relay
  should have moved them. That check runs on its own timer, so it still fires while a relay pass
  hangs; every database connection also has a 15-second client-side query timeout and TCP
  keep-alive, so a pass on a dead connection fails instead of hanging (#183 I5).

### Retries and failures

- **Default:** 8 attempts with exponential backoff from 10 seconds (10 s, 20 s, ... 640 s), so
  about 21 minutes in total (#183 I14). A job type can override this. For example, fiscal receipts may retry for longer,
  because a receipt must eventually be issued.
- **Failed jobs are kept for 30 days** (`removeOnFail: { age }`). Each failed attempt is logged
  with the job ID, queue, attempt and reason, without payload PII: as a warning while retries
  remain, and as an error once the job has failed for good (out of attempts, unrecoverable, or
  failed by BullMQ itself, #183 I8). The reason BullMQ keeps
  in Redis is cleaned like the logs, so query values never land there (#183 I4). An outbox row
  whose job Redis refuses for good is logged and set aside for 5 minutes (`next_attempt_at`), so
  newer events go on, however many such rows there are; it is tried again after that, and the
  backlog alarm keeps reporting it (#183 I10, #230). An answer that says Redis itself is in trouble
  (out of memory, loading, read-only, scripts missing) refuses no row: the pass fails, every event
  keeps its place, and readiness fails once no pass has succeeded for 2 minutes (#565). BullMQ loads
  its Lua scripts only once, so the queue connection loads them again whenever it comes back: a
  restarted Redis has none, and `addBulk` cannot work without them. Completed jobs are kept
  for 1 day for debugging.
- There is no staff screen for failed jobs. Staff get an email when a job fails for good, and
  developers use the logs and the `retry-failed-jobs` command (`docs/runbooks/money-problems.md`),
  which is enough at this size (amended 2026-12-24, #323 and #446).
  *Amended by #433 (R3), 2026-12-25:* the command lists the failed jobs and runs one, or every
  one of a kind, again with all its attempts. It never prints a job's data.

### Rules for job code

- **Idempotent.** Every job may run more than once: retries, a relay re-add after a crash, or
  two workers during a deploy. A job checks the current state before acting. For example, the
  receipt job does nothing if the receipt is already `issued`. Outside effects use the provider's
  idempotency key where one exists.
- **No ordering guarantee.** Two events about the same order can be processed in either order.
  Consumers read the current state instead of trusting the event's payload to be the latest.
- **State changes still go through their owner.** A job in one module calls the other module's
  exported service, as a request would (ADR 0001).

### When Redis is down

- Requests keep working: they only write outbox rows to Postgres. Checkout is unaffected.
- The relay cannot add jobs, so rows wait in the outbox and are published once Redis is back.
  It starts no pass while its queue connection is down or an earlier add is still pending, so
  commands do not pile up in the client's offline queue (#183 I3).
- Scheduled jobs do not fire during the outage. Each one is written as a catch-up: the expiry
  job handles every overdue reservation, not only the last minute's. A missed run is just
  delayed. *Amended by #581, 2026-12-26:* of several daily runs missed in a row only the first is
  made up for, so a job about one certain day must find the others itself. The payout check does:
  `payout_checks` holds the days it finished, and a run also checks the last week's missing ones.

## Consequences

- No event is lost: if the state change committed, its event is in Postgres and will be
  published, provided its consumers ship before its producer runs in production (see above).
- A second Redis use joins rate limiting. BullMQ needs Redis persistence and no key eviction
  (`maxmemory-policy noeviction`). ElastiCache is configured for this in Phase 8, and Compose
  matches it in 3c.
- Side effects are delayed by up to about a second of relay polling plus queue time. That is
  acceptable for emails, receipts and stock updates.
- Polling costs one cheap indexed query per second per worker while idle.
- Two writers to Redis (rate limiting, BullMQ) share one instance; a separate one is considered
  only if measurements in Phase 7 call for it.
- Revisit if the outbox grows beyond what polling handles (thousands of events a second); that
  would be the point for LISTEN/NOTIFY or change data capture.

## Alternatives considered

- **`@nestjs/bullmq`:** the official Nest wrapper with decorator-based processors. Rejected: one
  more dependency over plain BullMQ for little gain, and its support for the node-redis client
  is unverified.
- **Push to the queue right after commit, no outbox:** simpler, but a crash or Redis outage
  between commit and push loses the side effect. CLAUDE.md requires the outbox.
- **Postgres-only jobs (pg-boss, or the Postgres backend that BullMQ 6 ships, `dist/postgres/`):**
  one system fewer, and jobs would survive a Redis outage. Rejected for now: the stack already
  runs Redis (ADR 0006), BullMQ's Redis backend is the one with years of production use (the
  Postgres one is new in 6.x and we have not assessed it), and the outbox already keeps events
  safe in Postgres. Worth revisiting if the Postgres backend matures.
- **LISTEN/NOTIFY to wake the relay:** lower latency, but notifications are lost while no
  listener is connected, so polling is still needed as a fallback. Not worth it at our volume.
- **Change data capture (Debezium) reading the WAL:** no polling and strict ordering, but it
  adds Kafka Connect or a similar runtime to operate. Far beyond this shop's scale.
- **One shared queue:** simpler to set up, but a failing provider's retries would delay every
  other job type.
- **One job per event that calls every consumer:** fewer jobs, but one consumer's failure
  re-runs all the others, so every consumer must tolerate repeats caused by its neighbours.

## Amendments

### The request ID in queued jobs

A job's logs said what failed but not which request caused it, so tracing a customer's report
from the API's logs to the email or receipt job meant matching times by hand.

- **Recorded where the event is written.** `outbox_events` has `request_id` and `traceparent`
  (both nullable, with CHECKs on their formats). `OutboxService.write` fills them from the
  current trace context (`src/platform/trace-context.ts`, async-local storage), so no caller
  passes them. The API sets the context for each request in `TraceContextInterceptor`: the
  request's ID (`X-Request-Id`, the API's own unless a trusted proxy sent it, #100) and the W3C
  `traceparent`, under the same rule: only from a trusted proxy (`TRUST_PROXY`), only version
  `00` and well formed; anything else is dropped. Code outside a request (scheduled jobs,
  `create-admin`) has no context and writes nulls.
- **Carried in the envelope.** The relay adds `requestId` and `traceparent` to a job's envelope
  when the row has them; `envelopeSchema` accepts both as optional.
- **Bound in the job.** The job runner runs each job in a pino child logger
  (`jobLogContext`, nestjs-pino's `runInContext`) bound to `job`, `jobId` and, for a job a
  request led to, `requestId` and `traceparent`; every `Logger` call in the job carries them.
  The job also runs in that trace context, so an event it writes keeps the original request ID
  (request → event → job → event → job). Failure logs, which BullMQ fires outside the job,
  name the request ID too. Scheduled jobs carry none.
- **Not done:** no tracing library or span export (OpenTelemetry). The stored `traceparent` is
  what one would continue from; the job does not start a span of its own.
- **Rolling deploys:** `envelopeSchema` stays strict, so a worker older than this change would
  refuse (as unrecoverable) a job whose envelope carries the new fields. Nothing runs in
  production yet, so this costs nothing today; it is the rule for any later envelope field:
  ship the reading side before the writing side.

### Amendment (2026-12-26, #625): request IDs only from the API

A load balancer passes on the `X-Request-Id` and `traceparent` a client sends, so "only from a
trusted proxy" protected nothing behind one. The API now ignores both and always makes its own request
ID. The `traceparent` column and field stay, empty, for when the API creates traces itself.

### Amendment (2026-12-27, #589): events queued again after Redis lost them

Redis can lose its last moments in a failover, or everything on a server without a copy. The jobs of
published events are then gone. `requeue-events --since <time>` marks those events as not published,
and the relay queues them again. It goes back 24 hours at most: that long Redis keeps finished jobs,
whose IDs stop a second run. Where Redis lost those too, the jobs run again and find their work done.
That was checked for every consumer: emails are recorded under their event for 90 days, receipts,
refunds, waybills and discounts look at their own row first. One gap was closed: a refund the
provider had refused was asked for again at once (ADR 0022).
